import { assert, it } from "@effect/vitest";
import type { McpStdioTransport, ResolvedMcpServer } from "@stego-dev/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as SharedStdioMcpPool from "./SharedStdioMcpPool.ts";

const encodeJson = Schema.encodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const jsonBytes = (value: unknown): Uint8Array => textEncoder.encode(encodeJson(value));

const stdioTransport = (overrides: Partial<McpStdioTransport> = {}): McpStdioTransport => ({
  type: "stdio",
  command: "node",
  args: ["stateless-mcp.mjs"],
  env: [],
  shared: true,
  ...overrides,
});

interface FakeChildRecord {
  readonly received: Array<Record<string, unknown>>;
  readonly pushStdout: (message: unknown) => Effect.Effect<void>;
  readonly crash: (exitCode?: number) => Effect.Effect<void>;
  readonly killed: { value: boolean };
}

interface FakeSpawnerOptions {
  readonly failNextSpawns?: number;
  readonly onMessage?: (
    message: Record<string, unknown>,
    child: FakeChildRecord,
  ) => Effect.Effect<void>;
}

const makeFakeSpawner = (options: FakeSpawnerOptions = {}) =>
  Effect.sync(() => {
    let remainingSpawnFailures = options.failNextSpawns ?? 0;
    const children: Array<FakeChildRecord> = [];
    let spawnCount = 0;

    const spawner = ChildProcessSpawner.make(() =>
      Effect.gen(function* () {
        spawnCount += 1;
        if (remainingSpawnFailures > 0) {
          remainingSpawnFailures -= 1;
          return yield* PlatformError.systemError({
            _tag: "NotFound",
            module: "ChildProcess",
            method: "spawn",
            description: "simulated spawn failure",
          });
        }

        const stdoutQueue = yield* Queue.unbounded<Uint8Array, Cause.Done>();
        const exitDeferred = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
        const received: Array<Record<string, unknown>> = [];
        const killed = { value: false };
        let lineBuffer = "";

        const childRecord: FakeChildRecord = {
          received,
          killed,
          pushStdout: (message) =>
            Queue.offer(stdoutQueue, textEncoder.encode(`${encodeJson(message)}\n`)).pipe(
              Effect.asVoid,
            ),
          crash: (code = 1) =>
            Effect.gen(function* () {
              yield* Queue.end(stdoutQueue).pipe(Effect.ignore);
              yield* Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(code)).pipe(
                Effect.ignore,
              );
            }),
        };
        children.push(childRecord);

        const defaultHandler = (message: Record<string, unknown>) => {
          if (message.method === "initialize" && message.id !== undefined) {
            return childRecord.pushStdout({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                protocolVersion: "2025-06-18",
                capabilities: { tools: {} },
                serverInfo: { name: "fake-shared-stdio", version: "1.0.0" },
              },
            });
          }
          if (message.method === "tools/call" && message.id !== undefined) {
            const params = message.params as { readonly name?: string } | undefined;
            return childRecord.pushStdout({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                content: [{ type: "text", text: `ok:${params?.name ?? "unknown"}` }],
              },
            });
          }
          return Effect.void;
        };

        const stdin = Sink.forEach<Uint8Array, void, never, never>((chunk) =>
          Effect.gen(function* () {
            lineBuffer += textDecoder.decode(chunk);
            while (true) {
              const newline = lineBuffer.indexOf("\n");
              if (newline === -1) break;
              const line = lineBuffer.slice(0, newline).trim();
              lineBuffer = lineBuffer.slice(newline + 1);
              if (line.length === 0) continue;
              const parsed = decodeJson(line) as Record<string, unknown>;
              received.push(parsed);
              yield* (options.onMessage ?? defaultHandler)(parsed, childRecord);
            }
          }),
        );

        const stdout = Stream.fromQueue(stdoutQueue);

        return ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1000 + spawnCount),
          stdin,
          stdout,
          stderr: Stream.empty,
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
          unref: Effect.succeed(Effect.void),
          isRunning: Deferred.isDone(exitDeferred).pipe(Effect.map((done) => !done)),
          exitCode: Deferred.await(exitDeferred),
          exitStatus: Deferred.await(exitDeferred).pipe(
            Effect.map((code) => ({ _tag: "Exited" as const, code })),
          ),
          kill: () =>
            Effect.gen(function* () {
              killed.value = true;
              yield* Queue.end(stdoutQueue).pipe(Effect.ignore);
              yield* Deferred.succeed(exitDeferred, ChildProcessSpawner.ExitCode(0)).pipe(
                Effect.ignore,
              );
            }),
        });
      }),
    );

    return {
      spawner,
      children,
      getSpawnCount: () => spawnCount,
    };
  });

it("isEligibleForSharedStdioPool enforces opt-in and hard safety blocks", () => {
  const check = (server: ResolvedMcpServer) =>
    SharedStdioMcpPool.isEligibleForSharedStdioPool(server);

  // HTTP servers are never stdio-pool eligible.
  assert.isFalse(
    check({
      name: "remote",
      transport: { type: "http", url: "https://example.com/mcp", headers: [] },
    }),
  );

  // Explicit opt-in works for plain stateless stdio servers.
  assert.isTrue(
    check({
      name: "calc",
      transport: stdioTransport({ shared: true }),
    }),
  );

  // Unmarked arbitrary stdio servers stay non-pooled by default.
  assert.isFalse(
    check({
      name: "files",
      transport: { type: "stdio", command: "files-mcp", args: [], env: [] },
    }),
  );

  // A package name alone never opts a server into cross-thread sharing.
  assert.isFalse(
    check({
      name: "docs",
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "@upstash/context7-mcp@1.2.3"],
        env: [],
      },
    }),
  );
  assert.isFalse(
    check({
      name: "think",
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
        env: [],
      },
    }),
  );

  // An explicit opt-out keeps the process private.
  assert.isFalse(
    check({
      name: "docs",
      transport: {
        type: "stdio",
        command: "npx",
        args: ["-y", "@upstash/context7-mcp"],
        env: [],
        shared: false,
      },
    }),
  );

  // Stateful browser/session servers are hard-blocked even with shared: true.
  const statefulCases: ReadonlyArray<ResolvedMcpServer> = [
    {
      name: "playwright",
      transport: stdioTransport({ command: "npx", args: ["-y", "@playwright/mcp"], shared: true }),
    },
    {
      name: "my-tool",
      transport: stdioTransport({
        command: "npx",
        args: ["-y", "chrome-devtools-mcp@latest"],
        shared: true,
      }),
    },
    {
      name: "pupp",
      transport: stdioTransport({
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-puppeteer"],
        shared: true,
      }),
    },
    {
      name: "browser-helper",
      transport: stdioTransport({ command: "custom-mcp", args: [], shared: true }),
    },
    {
      name: "custom-profile",
      transport: stdioTransport({
        command: "custom-mcp",
        args: ["--user-data-dir=/tmp/profile"],
        shared: true,
      }),
    },
    {
      name: "cdp-tool",
      transport: stdioTransport({
        command: "custom-mcp",
        args: ["--remote-debugging-port=9222"],
        shared: true,
      }),
    },
  ];
  for (const server of statefulCases) {
    assert.isFalse(check(server), `expected stateful server '${server.name}' to be rejected`);
  }

  // Per-thread or per-session bindings in env/args are hard-blocked even with shared: true.
  const threadBoundCases: ReadonlyArray<ResolvedMcpServer> = [
    {
      name: "bound-stego",
      transport: stdioTransport({
        env: [{ name: "STEGO_THREAD_ID", value: "thread-1", sensitive: false }],
        shared: true,
      }),
    },
    {
      name: "bound-t3",
      transport: stdioTransport({
        env: [{ name: "T3_THREAD_ID", value: "thread-1", sensitive: false }],
        shared: true,
      }),
    },
    {
      name: "bound-session",
      transport: stdioTransport({
        env: [{ name: "SESSION_ID", value: "sess-1", sensitive: false }],
        shared: true,
      }),
    },
    {
      name: "bound-value",
      transport: stdioTransport({
        env: [{ name: "CUSTOM_TAG", value: "prefix-${STEGO_THREAD_ID}", sensitive: false }],
        shared: true,
      }),
    },
    {
      name: "bound-arg",
      transport: stdioTransport({
        args: ["server.mjs", "--thread-id=abc"],
        shared: true,
      }),
    },
    {
      name: "bound-arg-ref",
      transport: stdioTransport({
        args: ["server.mjs", "${SESSION_ID}"],
        shared: true,
      }),
    },
  ];
  for (const server of threadBoundCases) {
    assert.isFalse(check(server), `expected thread-bound server '${server.name}' to be rejected`);
  }
});

it("computeSharedStdioPoolKey keys by (cwd, serverName, sha256(command, args, sortedEnv))", () => {
  const keyA = SharedStdioMcpPool.computeSharedStdioPoolKey({
    cwd: "/repo/a",
    serverName: "calc",
    transport: stdioTransport({
      env: [
        { name: "B_KEY", value: "2", sensitive: false },
        { name: "A_KEY", value: "1", sensitive: false },
      ],
    }),
  });
  const keyASortedDifferently = SharedStdioMcpPool.computeSharedStdioPoolKey({
    cwd: "/repo/a",
    serverName: "calc",
    transport: stdioTransport({
      env: [
        { name: "A_KEY", value: "1", sensitive: false },
        { name: "B_KEY", value: "2", sensitive: false },
      ],
    }),
  });
  const keyDifferentCwd = SharedStdioMcpPool.computeSharedStdioPoolKey({
    cwd: "/repo/b",
    serverName: "calc",
    transport: stdioTransport({
      env: [
        { name: "A_KEY", value: "1", sensitive: false },
        { name: "B_KEY", value: "2", sensitive: false },
      ],
    }),
  });
  const keyDifferentName = SharedStdioMcpPool.computeSharedStdioPoolKey({
    cwd: "/repo/a",
    serverName: "other",
    transport: stdioTransport({
      env: [
        { name: "A_KEY", value: "1", sensitive: false },
        { name: "B_KEY", value: "2", sensitive: false },
      ],
    }),
  });
  const keyDifferentArg = SharedStdioMcpPool.computeSharedStdioPoolKey({
    cwd: "/repo/a",
    serverName: "calc",
    transport: stdioTransport({
      args: ["other.mjs"],
      env: [
        { name: "A_KEY", value: "1", sensitive: false },
        { name: "B_KEY", value: "2", sensitive: false },
      ],
    }),
  });

  assert.strictEqual(keyA, keyASortedDifferently);
  assert.notStrictEqual(keyA, keyDifferentCwd);
  assert.notStrictEqual(keyA, keyDifferentName);
  assert.notStrictEqual(keyA, keyDifferentArg);
});

it.effect(
  "multiplexes concurrent callers with remapped JSON-RPC ids and caches a single initialize handshake",
  () =>
    Effect.gen(function* () {
      const heldCalls: Array<{ readonly id: unknown; readonly name: string }> = [];
      const bothArrived = yield* Deferred.make<void>();
      let childRef: FakeChildRecord | undefined;

      const fake = yield* makeFakeSpawner({
        onMessage: (message, child) =>
          Effect.gen(function* () {
            childRef = child;
            if (message.method === "initialize" && message.id !== undefined) {
              yield* child.pushStdout({
                jsonrpc: "2.0",
                id: message.id,
                result: {
                  protocolVersion: "2025-06-18",
                  capabilities: { tools: {} },
                  serverInfo: { name: "cached-server", version: "2.0.0" },
                },
              });
              return;
            }
            if (message.method === "tools/call" && message.id !== undefined) {
              const params = message.params as { readonly name: string };
              heldCalls.push({ id: message.id, name: params.name });
              if (heldCalls.length === 2) {
                yield* Deferred.succeed(bothArrived, undefined);
              }
            }
          }),
      });

      const poolLayer = SharedStdioMcpPool.layerWithOptions().pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fake.spawner)),
      );

      yield* Effect.gen(function* () {
        const pool = yield* SharedStdioMcpPool.SharedStdioMcpPool;
        const transport = stdioTransport();

        // Two callers both send initialize with id: 1.
        const [initA, initB] = yield* Effect.all(
          [
            pool.sendJsonRpc({
              cwd: "/workspace",
              serverName: "calc",
              transport,
              body: jsonBytes({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
            }),
            pool.sendJsonRpc({
              cwd: "/workspace",
              serverName: "calc",
              transport,
              body: jsonBytes({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
            }),
          ],
          { concurrency: "unbounded" },
        );

        assert.strictEqual(fake.getSpawnCount(), 1);
        assert.strictEqual(initA.kind, "json");
        assert.strictEqual(initB.kind, "json");
        if (initA.kind !== "json" || initB.kind !== "json") {
          throw new Error("Expected JSON initialize responses");
        }
        assert.deepStrictEqual(decodeJson(initA.body), decodeJson(initB.body));

        // Subsequent notifications/initialized must be accepted without re-sending upstream.
        const notif = yield* pool.sendJsonRpc({
          cwd: "/workspace",
          serverName: "calc",
          transport,
          body: jsonBytes({ jsonrpc: "2.0", method: "notifications/initialized" }),
        });
        assert.strictEqual(notif.kind, "accepted");

        // Exactly one initialize and one notifications/initialized reached the child.
        const child = fake.children[0]!;
        assert.strictEqual(
          child.received.filter((message) => message.method === "initialize").length,
          1,
        );
        assert.strictEqual(
          child.received.filter((message) => message.method === "notifications/initialized").length,
          1,
        );

        // Two concurrent callers send tools/call with the exact same caller id (7).
        const callAFiber = yield* Effect.forkChild(
          pool.sendJsonRpc({
            cwd: "/workspace",
            serverName: "calc",
            transport,
            body: jsonBytes({
              jsonrpc: "2.0",
              id: 7,
              method: "tools/call",
              params: { name: "alpha" },
            }),
          }),
        );
        const callBFiber = yield* Effect.forkChild(
          pool.sendJsonRpc({
            cwd: "/workspace",
            serverName: "calc",
            transport,
            body: jsonBytes({
              jsonrpc: "2.0",
              id: 7,
              method: "tools/call",
              params: { name: "beta" },
            }),
          }),
        );

        yield* Deferred.await(bothArrived);
        assert.strictEqual(heldCalls.length, 2);
        // Upstream ids must be distinct.
        assert.notStrictEqual(heldCalls[0]!.id, heldCalls[1]!.id);

        // Reply out of order to prove exact response demultiplexing.
        for (const call of [...heldCalls].reverse()) {
          yield* childRef!.pushStdout({
            jsonrpc: "2.0",
            id: call.id,
            result: { tool: call.name },
          });
        }

        const [resA, resB] = yield* Effect.all([Fiber.join(callAFiber), Fiber.join(callBFiber)]);
        assert.strictEqual(resA.kind, "json");
        assert.strictEqual(resB.kind, "json");
        if (resA.kind !== "json" || resB.kind !== "json") {
          throw new Error("Expected JSON tool call responses");
        }
        assert.deepStrictEqual(decodeJson(resA.body), {
          jsonrpc: "2.0",
          id: 7,
          result: { tool: "alpha" },
        });
        assert.deepStrictEqual(decodeJson(resB.body), {
          jsonrpc: "2.0",
          id: 7,
          result: { tool: "beta" },
        });
      }).pipe(Effect.provide(poolLayer));
    }).pipe(Effect.provide(TestClock.layer())),
);

it.effect("enforces 10-second failure cooldown after spawn failure or crash", () =>
  Effect.gen(function* () {
    const fake = yield* makeFakeSpawner({ failNextSpawns: 1 });
    const poolLayer = SharedStdioMcpPool.layerWithOptions().pipe(
      Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fake.spawner)),
    );

    yield* Effect.gen(function* () {
      const pool = yield* SharedStdioMcpPool.SharedStdioMcpPool;
      const transport = stdioTransport();
      const request = {
        cwd: "/workspace",
        serverName: "flaky",
        transport,
        body: jsonBytes({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ping" } }),
      };

      // First call fails during spawn -> starts 10s cooldown.
      const firstError = yield* pool.sendJsonRpc(request).pipe(Effect.flip);
      assert.strictEqual(firstError.reason, "spawn_failed");
      assert.strictEqual(fake.getSpawnCount(), 1);

      // Requests within 10s fail fast with cooldown without spawning again.
      yield* TestClock.adjust("9 seconds");
      const cooldownError = yield* pool.sendJsonRpc(request).pipe(Effect.flip);
      assert.strictEqual(cooldownError.reason, "cooldown");
      assert.strictEqual(fake.getSpawnCount(), 1);

      // Once 10s elapses, spawning resumes and succeeds.
      yield* TestClock.adjust("1 second");
      const recovered = yield* pool.sendJsonRpc(request);
      assert.strictEqual(recovered.kind, "json");
      assert.strictEqual(fake.getSpawnCount(), 2);

      // Runtime crash also triggers 10s cooldown.
      yield* fake.children[0]!.crash(1);
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      const postCrashError = yield* pool.sendJsonRpc(request).pipe(Effect.flip);
      assert.strictEqual(postCrashError.reason, "cooldown");
      assert.strictEqual(fake.getSpawnCount(), 2);

      yield* TestClock.adjust(`${SharedStdioMcpPool.SHARED_STDIO_FAILURE_COOLDOWN_MS} millis`);
      const afterCrashRecovered = yield* pool.sendJsonRpc(request);
      assert.strictEqual(afterCrashRecovered.kind, "json");
      assert.strictEqual(fake.getSpawnCount(), 3);
    }).pipe(Effect.provide(poolLayer));
  }).pipe(Effect.provide(TestClock.layer())),
);

it.effect(
  "auto-closes idle processes after idle timeout without cooldown and supports trimIdle",
  () =>
    Effect.gen(function* () {
      const heldStarted = yield* Deferred.make<void>();
      let heldUpstreamId: unknown;
      let activeChild: FakeChildRecord | undefined;

      const fake = yield* makeFakeSpawner({
        onMessage: (message, child) =>
          Effect.gen(function* () {
            if (message.method === "initialize" && message.id !== undefined) {
              yield* child.pushStdout({
                jsonrpc: "2.0",
                id: message.id,
                result: {
                  protocolVersion: "2025-06-18",
                  capabilities: { tools: {} },
                  serverInfo: { name: "idle-test", version: "1.0.0" },
                },
              });
              return;
            }
            if (message.method === "tools/call" && message.id !== undefined) {
              const params = message.params as { readonly name: string };
              if (params.name === "hold") {
                heldUpstreamId = message.id;
                activeChild = child;
                yield* Deferred.succeed(heldStarted, undefined);
                return;
              }
              yield* child.pushStdout({
                jsonrpc: "2.0",
                id: message.id,
                result: { ok: true },
              });
            }
          }),
      });

      const poolLayer = SharedStdioMcpPool.layerWithOptions().pipe(
        Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, fake.spawner)),
      );

      yield* Effect.gen(function* () {
        const pool = yield* SharedStdioMcpPool.SharedStdioMcpPool;
        const transport = stdioTransport();
        const call = (serverName: string, toolName: string) =>
          pool.sendJsonRpc({
            cwd: "/workspace",
            serverName,
            transport,
            body: jsonBytes({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: toolName },
            }),
          });

        // Spawn an idle server and verify 5-minute default idle shutdown.
        yield* call("idle-server", "fast");
        assert.strictEqual(yield* pool.activeProcessCount, 1);

        yield* TestClock.adjust("4 minutes");
        yield* TestClock.adjust("59 seconds");
        assert.strictEqual(yield* pool.activeProcessCount, 1);

        yield* TestClock.adjust("1 second");
        yield* Effect.yieldNow;
        assert.strictEqual(yield* pool.activeProcessCount, 0);
        assert.isTrue(fake.children[0]!.killed.value);

        // Idle shutdown must not trigger failure cooldown: next request immediately spawns cleanly.
        const respawned = yield* call("idle-server", "fast");
        assert.strictEqual(respawned.kind, "json");
        assert.strictEqual(fake.getSpawnCount(), 2);

        // Spawn a second server with an in-flight call, then call trimIdle:
        // only the idle server should close while the busy server stays alive.
        const busyFiber = yield* Effect.forkChild(call("busy-server", "hold"));
        yield* Deferred.await(heldStarted);
        assert.strictEqual(yield* pool.activeProcessCount, 2);

        yield* pool.trimIdle;
        assert.strictEqual(yield* pool.activeProcessCount, 1);

        // Finish the in-flight call cleanly.
        yield* activeChild!.pushStdout({
          jsonrpc: "2.0",
          id: heldUpstreamId,
          result: { completed: true },
        });
        const busyResult = yield* Fiber.join(busyFiber);
        assert.strictEqual(busyResult.kind, "json");
      }).pipe(Effect.provide(poolLayer));
    }).pipe(Effect.provide(TestClock.layer())),
);
