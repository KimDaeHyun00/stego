// @effect-diagnostics-next-line nodeBuiltinImport:off -- sync SHA-256 keeps pool key computation pure.
import * as NodeCrypto from "node:crypto";

import {
  mcpServerVariableRecord,
  type McpServerTransport,
  type McpStdioTransport,
} from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as KeyedLock from "@stego-dev/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

export const SHARED_STDIO_FAILURE_COOLDOWN_MS = 10_000;
export const DEFAULT_SHARED_STDIO_IDLE_MS = 5 * 60_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_MCP_PROTOCOL_VERSION = "2025-06-18";

const decodeJsonUnknown = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));

/** Browser and stateful session servers that must never be shared across threads. */
const STATEFUL_SERVER_PATTERN =
  /(?:^|[^a-z0-9])(playwright|chrome[-_]?devtools|chromedevtools|devtools[-_]?mcp|puppeteer|browser|browserbase|selenium|webdriver|cypress)(?:$|[^a-z0-9])/i;

/** CLI flags that bind a server process to a specific user profile, session, or thread. */
const STATEFUL_ARG_PATTERN =
  /^--(?:user-data-dir|profile-directory|session-id|thread-id|cdp-endpoint|remote-debugging-port|remote-debugging-address)(?:=|$)/i;

/** Environment variable names that indicate per-thread or per-session binding. */
const THREAD_BOUND_ENV_NAME_PATTERN =
  /^(?:(?:STEGO|T3|MCP|PROVIDER)_)?(?:THREAD_ID|SESSION_ID|CONVERSATION_ID|RUN_ID)$|^STEGO_ACP_MCP_(?:AUTHORIZATION|ENDPOINT)$/i;

/** References to per-thread or per-session variables inside args or env values. */
const THREAD_BOUND_VALUE_PATTERN =
  /(?:\$\{?(?:env:)?(?:STEGO_THREAD_ID|T3_THREAD_ID|THREAD_ID|SESSION_ID|STEGO_SESSION_ID|T3_SESSION_ID|MCP_SESSION_ID|PROVIDER_SESSION_ID|CONVERSATION_ID|RUN_ID)\b|--(?:thread-id|session-id)(?:=|\s|$))/i;

const HOST_ENV_BLOCKLIST_PATTERN = THREAD_BOUND_ENV_NAME_PATTERN;

export type SharedStdioMcpPoolErrorReason =
  | "ineligible"
  | "cooldown"
  | "spawn_failed"
  | "handshake_failed"
  | "process_exited"
  | "request_failed"
  | "timeout"
  | "invalid_message"
  | "pool_closed";

export class SharedStdioMcpPoolError extends Schema.TaggedError<SharedStdioMcpPoolError>()(
  "SharedStdioMcpPoolError",
  {
    serverName: Schema.String,
    reason: Schema.Literals([
      "ineligible",
      "cooldown",
      "spawn_failed",
      "handshake_failed",
      "process_exited",
      "request_failed",
      "timeout",
      "invalid_message",
      "pool_closed",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface SharedStdioEligibilityTarget {
  readonly name: string;
  readonly transport: McpServerTransport;
}

/**
 * Pure safety guard deciding whether a stdio MCP server may join the shared process pool.
 * Hard-blocks opt-outs, stateful browser/session servers, and thread-bound env/args even if opted in.
 */
export function isEligibleForSharedStdioPool(server: SharedStdioEligibilityTarget): boolean {
  if (server.transport.type !== "stdio") return false;
  if (server.transport.shared !== true) return false;

  const { command, args, env } = server.transport;
  if (STATEFUL_SERVER_PATTERN.test(server.name) || STATEFUL_SERVER_PATTERN.test(command)) {
    return false;
  }
  for (const arg of args) {
    if (
      STATEFUL_SERVER_PATTERN.test(arg) ||
      STATEFUL_ARG_PATTERN.test(arg.trim()) ||
      THREAD_BOUND_VALUE_PATTERN.test(arg)
    ) {
      return false;
    }
  }
  if (THREAD_BOUND_VALUE_PATTERN.test(command)) {
    return false;
  }
  for (const variable of env) {
    if (
      THREAD_BOUND_ENV_NAME_PATTERN.test(variable.name.trim()) ||
      THREAD_BOUND_VALUE_PATTERN.test(variable.value)
    ) {
      return false;
    }
  }

  return true;
}

export interface SharedStdioPoolKeyInput {
  readonly cwd: string;
  readonly serverName: string;
  readonly transport: McpStdioTransport;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Deterministic pool key: `(cwd, serverName, sha256(command, args, sortedEnv))`. */
export function computeSharedStdioPoolKey(input: SharedStdioPoolKeyInput): string {
  const sortedEnv = Object.entries(mcpServerVariableRecord(input.transport.env)).toSorted(
    ([left], [right]) => compareCodeUnits(left, right),
  );
  const digestPayload = encodeJsonUnknown([
    input.transport.command,
    [...input.transport.args],
    sortedEnv,
  ]);
  const hash = NodeCrypto.createHash("sha256").update(digestPayload).digest("hex");
  return `${input.cwd}\u0000${input.serverName}\u0000${hash}`;
}

export interface SharedStdioJsonRpcRequest {
  readonly cwd: string;
  readonly serverName: string;
  readonly transport: McpStdioTransport;
  readonly body: Uint8Array;
}

export type SharedStdioJsonRpcResponse =
  | { readonly kind: "accepted" }
  | { readonly kind: "json"; readonly body: string }
  | { readonly kind: "parse_error"; readonly body: string };

export interface SharedStdioMcpPoolShape {
  /** Sends a raw JSON-RPC 2.0 HTTP payload to the shared stdio process for this server. */
  readonly sendJsonRpc: (
    request: SharedStdioJsonRpcRequest,
  ) => Effect.Effect<SharedStdioJsonRpcResponse, SharedStdioMcpPoolError>;
  /** Stops idle shared stdio processes with no in-flight requests (hook for MemoryPressureTrimmer). */
  readonly trimIdle: Effect.Effect<void>;
  /** Stops any pooled processes belonging to `serverName`. */
  readonly invalidateServer: (serverName: string) => Effect.Effect<void>;
  /** Current number of live pooled stdio processes (for diagnostics and tests). */
  readonly activeProcessCount: Effect.Effect<number>;
}

export class SharedStdioMcpPool extends Context.Service<
  SharedStdioMcpPool,
  SharedStdioMcpPoolShape
>()("stego/mcp/SharedStdioMcpPool") {}

export interface SharedStdioMcpPoolOptions {
  readonly idleTimeoutMs?: number | undefined;
  readonly failureCooldownMs?: number | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
}

interface JsonRpcRecord {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

interface PendingRpcCall {
  readonly callerId: unknown;
  readonly deferred: Deferred.Deferred<JsonRpcRecord, SharedStdioMcpPoolError>;
}

interface PoolEntry {
  readonly key: string;
  readonly serverName: string;
  readonly scope: Scope.Closeable;
  readonly handle: ChildProcessSpawner.ChildProcessHandle;
  readonly writeMutex: Semaphore.Semaphore;
  readonly pending: Map<number, PendingRpcCall>;
  readonly cachedInitializeResult: unknown;
  nextUpstreamId: number;
  inFlightCount: number;
  lastActivityAtMs: number;
  idleTimerFiber: Fiber.Fiber<void, never> | null;
  closed: boolean;
  intentionalClose: boolean;
}

function asJsonRpcRecord(value: unknown): JsonRpcRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRpcRecord)
    : null;
}

function extractInitializeProtocolVersion(message: unknown): string {
  const candidates = Array.isArray(message) ? message : [message];
  for (const item of candidates) {
    const record = asJsonRpcRecord(item);
    if (record?.method !== "initialize") continue;
    const params = asJsonRpcRecord(record.params);
    const version = params === null ? undefined : Reflect.get(params, "protocolVersion");
    if (typeof version === "string" && version.length > 0) {
      return version;
    }
  }
  return DEFAULT_MCP_PROTOCOL_VERSION;
}

function replyToServerRequest(envelope: JsonRpcRecord): unknown {
  return envelope.method === "ping"
    ? { jsonrpc: "2.0", id: envelope.id, result: {} }
    : { jsonrpc: "2.0", id: envelope.id, error: { code: -32601, message: "Method not found" } };
}

function buildSpawnEnv(
  hostEnv: Readonly<Record<string, string | undefined>>,
  transport: McpStdioTransport,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(hostEnv)) {
    if (value === undefined || HOST_ENV_BLOCKLIST_PATTERN.test(name)) continue;
    env[name] = value;
  }
  for (const [name, value] of Object.entries(mcpServerVariableRecord(transport.env))) {
    if (HOST_ENV_BLOCKLIST_PATTERN.test(name)) continue;
    env[name] = value;
  }
  return env;
}

const make = Effect.fn("SharedStdioMcpPool.make")(function* (
  options: SharedStdioMcpPoolOptions = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const hostEnvOption = yield* Effect.serviceOption(HostProcess.Environment);
  const hostEnv: Readonly<Record<string, string | undefined>> = Option.getOrElse(
    hostEnvOption,
    () => ({}),
  );

  const idleTimeoutMs = Math.max(
    1,
    Math.floor(options.idleTimeoutMs ?? DEFAULT_SHARED_STDIO_IDLE_MS),
  );
  const failureCooldownMs = Math.max(
    0,
    Math.floor(options.failureCooldownMs ?? SHARED_STDIO_FAILURE_COOLDOWN_MS),
  );
  const handshakeTimeoutMs = Math.max(
    1,
    Math.floor(options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS),
  );
  const requestTimeoutMs = Math.max(
    1,
    Math.floor(options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
  );

  const poolScope = yield* Scope.make("sequential");
  const closedRef = yield* Ref.make(false);
  const entries = new Map<string, PoolEntry>();
  const cooldownUntilByKey = new Map<string, number>();
  const startupLocks = yield* KeyedLock.make<string>();

  const cancelIdleTimer = (entry: PoolEntry) => {
    const fiber = entry.idleTimerFiber;
    if (fiber === null) return;
    entry.idleTimerFiber = null;
    fiber.interruptUnsafe();
  };

  const failPendingCalls = (entry: PoolEntry, error: SharedStdioMcpPoolError) =>
    Effect.suspend(() => {
      const pendingCalls = [...entry.pending.values()];
      entry.pending.clear();
      return Effect.forEach(
        pendingCalls,
        (call) => Deferred.fail(call.deferred, error).pipe(Effect.asVoid),
        { discard: true },
      );
    });

  const recordFailureCooldown = Effect.fnUntraced(function* (key: string) {
    if (failureCooldownMs <= 0) return;
    const nowMs = yield* Clock.currentTimeMillis;
    cooldownUntilByKey.set(key, nowMs + failureCooldownMs);
  });

  const destroyEntry = Effect.fn("SharedStdioMcpPool.destroyEntry")(function* (
    entry: PoolEntry,
    reason: { readonly intentional: boolean; readonly error: SharedStdioMcpPoolError },
  ) {
    if (entry.closed) return;
    entry.closed = true;
    if (reason.intentional) entry.intentionalClose = true;
    cancelIdleTimer(entry);
    if (entries.get(entry.key) === entry) {
      entries.delete(entry.key);
    }
    if (!entry.intentionalClose) {
      yield* recordFailureCooldown(entry.key);
    }
    yield* failPendingCalls(entry, reason.error);
    yield* Scope.close(entry.scope, Exit.void).pipe(Effect.ignore);
  });

  const scheduleIdleShutdown: (entry: PoolEntry) => Effect.Effect<void> = Effect.fnUntraced(
    function* (entry: PoolEntry) {
      if (entry.closed || entry.inFlightCount > 0) return;
      cancelIdleTimer(entry);
      const nowMs = yield* Clock.currentTimeMillis;
      const remainingMs = Math.max(0, entry.lastActivityAtMs + idleTimeoutMs - nowMs);
      let registered: Fiber.Fiber<void, never> | undefined;
      const fiber = yield* Effect.gen(function* () {
        if (remainingMs > 0) {
          yield* Effect.sleep(Duration.millis(remainingMs));
        }
        if (registered !== undefined && entry.idleTimerFiber === registered) {
          entry.idleTimerFiber = null;
        }
        if (entry.closed || entry.inFlightCount > 0) return;
        const wakeNowMs = yield* Clock.currentTimeMillis;
        if (wakeNowMs - entry.lastActivityAtMs < idleTimeoutMs) {
          yield* scheduleIdleShutdown(entry);
          return;
        }
        yield* destroyEntry(entry, {
          intentional: true,
          error: new SharedStdioMcpPoolError({
            serverName: entry.serverName,
            reason: "process_exited",
            message: `Shared stdio MCP server '${entry.serverName}' closed after being idle.`,
          }),
        });
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (registered !== undefined && entry.idleTimerFiber === registered) {
              entry.idleTimerFiber = null;
            }
          }),
        ),
        Effect.ignoreCause({ log: true }),
        Effect.forkIn(poolScope),
      );
      registered = fiber;
      if (fiber.pollUnsafe() === undefined) {
        entry.idleTimerFiber = fiber;
      }
    },
  );

  const writeLine = (
    entry: {
      readonly serverName: string;
      readonly handle: ChildProcessSpawner.ChildProcessHandle;
      readonly writeMutex: Semaphore.Semaphore;
    },
    message: unknown,
  ): Effect.Effect<void, SharedStdioMcpPoolError> =>
    entry.writeMutex.withPermits(1)(
      Effect.try({
        try: () => `${encodeJsonUnknown(message)}\n`,
        catch: (cause) =>
          new SharedStdioMcpPoolError({
            serverName: entry.serverName,
            reason: "request_failed",
            message: `Failed to serialize JSON-RPC message for '${entry.serverName}'.`,
            cause,
          }),
      }).pipe(
        Effect.flatMap((line) =>
          Stream.run(Stream.encodeText(Stream.make(line)), entry.handle.stdin).pipe(
            Effect.mapError(
              (cause) =>
                new SharedStdioMcpPoolError({
                  serverName: entry.serverName,
                  reason: "request_failed",
                  message: `Failed to write to stdin of shared stdio MCP server '${entry.serverName}'.`,
                  cause,
                }),
            ),
          ),
        ),
      ),
    );

  const handleStdoutLine = Effect.fnUntraced(function* (
    entryRef: { current: PoolEntry | null },
    serverName: string,
    pending: Map<number, PendingRpcCall>,
    handle: ChildProcessSpawner.ChildProcessHandle,
    writeMutex: Semaphore.Semaphore,
    line: string,
  ) {
    if (line.trim().length === 0) return;
    const parsed = decodeJsonUnknown(line);
    if (Option.isNone(parsed)) return;
    const messages = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
    for (const item of messages) {
      const record = asJsonRpcRecord(item);
      if (record === null) continue;
      const isResponse = typeof record.id === "number" && ("result" in record || "error" in record);
      if (isResponse) {
        const call = pending.get(record.id as number);
        if (call === undefined) continue;
        pending.delete(record.id as number);
        yield* Deferred.succeed(call.deferred, { ...record, id: call.callerId }).pipe(
          Effect.asVoid,
        );
        continue;
      }
      // Upstream server-initiated request: reply safely without targeting any specific thread.
      if (record.id !== undefined && typeof record.method === "string") {
        const target = entryRef.current ?? { serverName, handle, writeMutex };
        yield* writeLine(target, replyToServerRequest(record)).pipe(Effect.ignore);
      }
    }
  });

  const spawnAndInitialize = Effect.fn("SharedStdioMcpPool.spawnAndInitialize")(function* (
    key: string,
    request: SharedStdioJsonRpcRequest,
    protocolVersion: string,
  ): Effect.fn.Return<PoolEntry, SharedStdioMcpPoolError> {
    const nowMs = yield* Clock.currentTimeMillis;
    const cooldownUntil = cooldownUntilByKey.get(key);
    if (cooldownUntil !== undefined) {
      if (nowMs < cooldownUntil) {
        return yield* new SharedStdioMcpPoolError({
          serverName: request.serverName,
          reason: "cooldown",
          message: `Shared stdio MCP server '${request.serverName}' is in failure cooldown.`,
        });
      }
      cooldownUntilByKey.delete(key);
    }

    const entryScope = yield* Scope.make("sequential");
    const startup = Effect.gen(function* () {
      const command = ChildProcess.make(request.transport.command, [...request.transport.args], {
        ...(request.cwd.length > 0 ? { cwd: request.cwd } : {}),
        env: buildSpawnEnv(hostEnv, request.transport),
        extendEnv: false,
        stdin: { stream: "pipe", endOnDone: false },
        stdout: "pipe",
        stderr: "pipe",
        killSignal: "SIGTERM",
        forceKillAfter: Duration.seconds(2),
      });
      const handle = yield* Scope.provide(
        Effect.acquireRelease(
          spawner.spawn(command).pipe(
            Effect.mapError(
              (cause) =>
                new SharedStdioMcpPoolError({
                  serverName: request.serverName,
                  reason: "spawn_failed",
                  message: `Failed to spawn shared stdio MCP server '${request.serverName}'.`,
                  cause,
                }),
            ),
          ),
          (child) => child.kill().pipe(Effect.ignore),
        ),
        entryScope,
      );

      const writeMutex = yield* Semaphore.make(1);
      const pending = new Map<number, PendingRpcCall>();
      const entryRef: { current: PoolEntry | null } = { current: null };
      // Register handshake deferred before starting stdout/exit watchers to eliminate startup races.
      const handshakeId = 1;
      const handshakeDeferred = yield* Deferred.make<JsonRpcRecord, SharedStdioMcpPoolError>();
      pending.set(handshakeId, { callerId: handshakeId, deferred: handshakeDeferred });

      // Drain stderr so the child cannot block on a full pipe buffer.
      yield* handle.stderr.pipe(Stream.runDrain, Effect.ignore, Effect.forkIn(entryScope));

      // Read stdout NDJSON frames and resolve pending calls by remapped upstream id.
      yield* handle.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.runForEach((line) =>
          handleStdoutLine(entryRef, request.serverName, pending, handle, writeMutex, line),
        ),
        Effect.ignore,
        Effect.andThen(
          Effect.suspend(() => {
            const live = entryRef.current;
            const error = new SharedStdioMcpPoolError({
              serverName: request.serverName,
              reason: "process_exited",
              message: `Shared stdio MCP server '${request.serverName}' closed stdout unexpectedly.`,
            });
            if (live !== null) {
              return destroyEntry(live, { intentional: false, error });
            }
            const pendingCalls = [...pending.values()];
            pending.clear();
            return Effect.forEach(
              pendingCalls,
              (call) => Deferred.fail(call.deferred, error).pipe(Effect.asVoid),
              { discard: true },
            );
          }),
        ),
        Effect.forkIn(entryScope),
      );

      // Watch child exit so crashes trigger cooldown even if stdout was already drained.
      yield* handle.exitCode.pipe(
        Effect.ignore,
        Effect.andThen(
          Effect.suspend(() => {
            const live = entryRef.current;
            const error = new SharedStdioMcpPoolError({
              serverName: request.serverName,
              reason: "process_exited",
              message: `Shared stdio MCP server '${request.serverName}' exited unexpectedly.`,
            });
            if (live === null) {
              const pendingCalls = [...pending.values()];
              pending.clear();
              return Effect.forEach(
                pendingCalls,
                (call) => Deferred.fail(call.deferred, error).pipe(Effect.asVoid),
                { discard: true },
              );
            }
            if (live.closed) return Effect.void;
            return destroyEntry(live, { intentional: false, error });
          }),
        ),
        Effect.forkIn(entryScope),
      );

      // Perform initialize + notifications/initialized once per process.
      yield* writeLine(
        { serverName: request.serverName, handle, writeMutex },
        {
          jsonrpc: "2.0",
          id: handshakeId,
          method: "initialize",
          params: {
            protocolVersion,
            capabilities: {},
            clientInfo: { name: "stego-shared-stdio-mcp-pool", version: "1.0.0" },
          },
        },
      );
      const handshakeResponse = yield* Deferred.await(handshakeDeferred).pipe(
        Effect.timeoutOrElse({
          duration: Duration.millis(handshakeTimeoutMs),
          orElse: () =>
            Effect.fail(
              new SharedStdioMcpPoolError({
                serverName: request.serverName,
                reason: "timeout",
                message: `Shared stdio MCP server '${request.serverName}' initialize handshake timed out.`,
              }),
            ),
        }),
        Effect.onExit(() =>
          Effect.sync(() => {
            pending.delete(handshakeId);
          }),
        ),
      );
      if (handshakeResponse.error !== undefined || !("result" in handshakeResponse)) {
        return yield* new SharedStdioMcpPoolError({
          serverName: request.serverName,
          reason: "handshake_failed",
          message: `Shared stdio MCP server '${request.serverName}' rejected initialize.`,
        });
      }

      yield* writeLine(
        { serverName: request.serverName, handle, writeMutex },
        { jsonrpc: "2.0", method: "notifications/initialized" },
      );

      const startedAtMs = yield* Clock.currentTimeMillis;
      const entry: PoolEntry = {
        key,
        serverName: request.serverName,
        scope: entryScope,
        handle,
        writeMutex,
        pending,
        cachedInitializeResult: handshakeResponse.result,
        nextUpstreamId: 2,
        inFlightCount: 0,
        lastActivityAtMs: startedAtMs,
        idleTimerFiber: null,
        closed: false,
        intentionalClose: false,
      };
      entryRef.current = entry;
      entries.set(key, entry);
      return entry;
    });

    return yield* startup.pipe(
      Effect.tapError(() =>
        Effect.gen(function* () {
          yield* recordFailureCooldown(key);
          yield* Scope.close(entryScope, Exit.void).pipe(Effect.ignore);
        }),
      ),
      Effect.onInterrupt(() => Scope.close(entryScope, Exit.void).pipe(Effect.ignore)),
    );
  });

  const getOrStartEntry = Effect.fn("SharedStdioMcpPool.getOrStartEntry")(function* (
    key: string,
    request: SharedStdioJsonRpcRequest,
    protocolVersion: string,
  ): Effect.fn.Return<PoolEntry, SharedStdioMcpPoolError> {
    if (yield* Ref.get(closedRef)) {
      return yield* new SharedStdioMcpPoolError({
        serverName: request.serverName,
        reason: "pool_closed",
        message: "Shared stdio MCP pool has been shut down.",
      });
    }
    const existing = entries.get(key);
    if (existing !== undefined && !existing.closed) {
      return existing;
    }
    return yield* startupLocks.withLock(
      key,
      Effect.gen(function* () {
        if (yield* Ref.get(closedRef)) {
          return yield* new SharedStdioMcpPoolError({
            serverName: request.serverName,
            reason: "pool_closed",
            message: "Shared stdio MCP pool has been shut down.",
          });
        }
        const raced = entries.get(key);
        if (raced !== undefined && !raced.closed) {
          return raced;
        }
        return yield* spawnAndInitialize(key, request, protocolVersion);
      }),
    );
  });

  const dispatchSingleMessage = Effect.fnUntraced(function* (
    entry: PoolEntry,
    record: JsonRpcRecord,
  ): Effect.fn.Return<Option.Option<JsonRpcRecord>, SharedStdioMcpPoolError> {
    const hasId = record.id !== undefined && record.id !== null;
    const method = typeof record.method === "string" ? record.method : undefined;

    if (!hasId) {
      // Initialize handshake already sent notifications/initialized once per process.
      if (method === "notifications/initialized" || method === "notifications/cancelled") {
        return Option.none();
      }
      if (method !== undefined) {
        yield* writeLine(entry, record);
      }
      return Option.none();
    }

    if (method === "initialize") {
      return Option.some({
        jsonrpc: "2.0",
        id: record.id,
        result: entry.cachedInitializeResult,
      });
    }

    if (entry.closed) {
      return yield* new SharedStdioMcpPoolError({
        serverName: entry.serverName,
        reason: "process_exited",
        message: `Shared stdio MCP server '${entry.serverName}' is no longer running.`,
      });
    }

    const upstreamId = entry.nextUpstreamId++;
    const deferred = yield* Deferred.make<JsonRpcRecord, SharedStdioMcpPoolError>();
    entry.pending.set(upstreamId, { callerId: record.id, deferred });

    const response = yield* writeLine(entry, { ...record, id: upstreamId }).pipe(
      Effect.tapError((error) =>
        destroyEntry(entry, { intentional: false, error }).pipe(Effect.ignore),
      ),
      Effect.andThen(
        Deferred.await(deferred).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(requestTimeoutMs),
            orElse: () =>
              Effect.fail(
                new SharedStdioMcpPoolError({
                  serverName: entry.serverName,
                  reason: "timeout",
                  message: `Shared stdio MCP request '${method ?? "unknown"}' to '${entry.serverName}' timed out.`,
                }),
              ),
          }),
        ),
      ),
      Effect.onExit(() =>
        Effect.sync(() => {
          entry.pending.delete(upstreamId);
        }),
      ),
    );
    return Option.some(response);
  });

  const sendJsonRpc: SharedStdioMcpPoolShape["sendJsonRpc"] = Effect.fn(
    "SharedStdioMcpPool.sendJsonRpc",
  )(function* (request) {
    if (!isEligibleForSharedStdioPool({ name: request.serverName, transport: request.transport })) {
      return yield* new SharedStdioMcpPoolError({
        serverName: request.serverName,
        reason: "ineligible",
        message: `Stdio MCP server '${request.serverName}' is not eligible for shared pooling.`,
      });
    }

    const rawText = new TextDecoder().decode(request.body);
    const parsed = decodeJsonUnknown(rawText);
    if (Option.isNone(parsed)) {
      return {
        kind: "parse_error",
        body: encodeJsonUnknown({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        }),
      } satisfies SharedStdioJsonRpcResponse;
    }

    const payload = parsed.value;
    const isBatch = Array.isArray(payload);
    const items = isBatch ? payload : [payload];
    const records: Array<JsonRpcRecord> = [];
    for (const item of items) {
      const record = asJsonRpcRecord(item);
      if (record === null) {
        return {
          kind: "parse_error",
          body: encodeJsonUnknown({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Invalid Request" },
          }),
        } satisfies SharedStdioJsonRpcResponse;
      }
      records.push(record);
    }

    const key = computeSharedStdioPoolKey({
      cwd: request.cwd,
      serverName: request.serverName,
      transport: request.transport,
    });
    const protocolVersion = extractInitializeProtocolVersion(payload);
    const entry = yield* getOrStartEntry(key, request, protocolVersion);

    const startedAtMs = yield* Clock.currentTimeMillis;
    entry.inFlightCount += 1;
    entry.lastActivityAtMs = startedAtMs;
    cancelIdleTimer(entry);

    return yield* Effect.forEach(records, (record) => dispatchSingleMessage(entry, record), {
      concurrency: isBatch ? "unbounded" : 1,
    }).pipe(
      Effect.map((results): SharedStdioJsonRpcResponse => {
        const responses = results.flatMap((result) =>
          Option.isSome(result) ? [result.value] : [],
        );
        if (responses.length === 0) return { kind: "accepted" };
        return {
          kind: "json",
          body: encodeJsonUnknown(isBatch ? responses : responses[0]),
        };
      }),
      Effect.ensuring(
        Effect.gen(function* () {
          entry.inFlightCount = Math.max(0, entry.inFlightCount - 1);
          entry.lastActivityAtMs = yield* Clock.currentTimeMillis;
          if (!entry.closed && entry.inFlightCount === 0) {
            yield* scheduleIdleShutdown(entry);
          }
        }).pipe(Effect.ignoreCause({ log: true })),
      ),
    );
  });

  const trimIdle: Effect.Effect<void> = Effect.gen(function* () {
    const nowMs = yield* Clock.currentTimeMillis;
    for (const [key, until] of cooldownUntilByKey) {
      if (until <= nowMs) cooldownUntilByKey.delete(key);
    }
    const idleEntries = [...entries.values()].filter(
      (entry) => !entry.closed && entry.inFlightCount === 0,
    );
    yield* Effect.forEach(
      idleEntries,
      (entry) =>
        destroyEntry(entry, {
          intentional: true,
          error: new SharedStdioMcpPoolError({
            serverName: entry.serverName,
            reason: "process_exited",
            message: `Shared stdio MCP server '${entry.serverName}' closed during idle trim.`,
          }),
        }),
      { discard: true },
    );
  }).pipe(Effect.withSpan("SharedStdioMcpPool.trimIdle"));

  const invalidateServer = Effect.fn("SharedStdioMcpPool.invalidateServer")(function* (
    serverName: string,
  ) {
    const targets = [...entries.values()].filter((entry) => entry.serverName === serverName);
    yield* Effect.forEach(
      targets,
      (entry) =>
        destroyEntry(entry, {
          intentional: true,
          error: new SharedStdioMcpPoolError({
            serverName: entry.serverName,
            reason: "process_exited",
            message: `Shared stdio MCP server '${entry.serverName}' invalidated.`,
          }),
        }),
      { discard: true },
    );
  });

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      yield* Ref.set(closedRef, true);
      const liveEntries = [...entries.values()];
      entries.clear();
      yield* Effect.forEach(
        liveEntries,
        (entry) =>
          destroyEntry(entry, {
            intentional: true,
            error: new SharedStdioMcpPoolError({
              serverName: entry.serverName,
              reason: "pool_closed",
              message: "Shared stdio MCP pool shut down.",
            }),
          }),
        { discard: true },
      );
      yield* Scope.close(poolScope, Exit.void).pipe(Effect.ignore);
    }).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        () => Effect.void,
      ),
    ),
  );

  return SharedStdioMcpPool.of({
    sendJsonRpc,
    trimIdle,
    invalidateServer,
    activeProcessCount: Effect.sync(() => entries.size),
  });
});

export const layerWithOptions = (options: SharedStdioMcpPoolOptions = {}) =>
  Layer.effect(SharedStdioMcpPool, make(options));

export const layer = layerWithOptions();
