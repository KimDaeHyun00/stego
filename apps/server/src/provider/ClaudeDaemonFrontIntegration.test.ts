// @effect-diagnostics nodeBuiltinImport:off - integration tests drive the real Rust daemon and a scripted CLI child.
// @effect-diagnostics globalDate:off - process-death polling is a plain promise loop inside test boundaries.
// @effect-diagnostics globalTimers:off - process-death polling is a plain promise loop inside test boundaries.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  ClaudeSettings,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { describe, expect } from "vite-plus/test";

import * as IdAllocator from "@stego-dev/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@stego-dev/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@stego-dev/provider-core/server/ProviderAdapter";
import * as ProviderEventLoggers from "@stego-dev/provider-core/server/ProviderEventLoggers";

import * as ServerConfig from "../config.ts";
import * as Metrics from "../observability/Metrics.ts";
import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ClaudeDaemonFrontProcess from "./ClaudeDaemonFrontProcess.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const isWindows = HostProcess.Platform.defaultValue() === "win32";
const executableName = (base: string) => (isWindows ? `${base}.exe` : base);
const pooldPath = [
  NodePath.join(repoRoot, "crates", "target", "debug", executableName("stego-poold")),
  NodePath.join(repoRoot, "crates", "target", "release", executableName("stego-poold")),
].find((candidate) => NodeFS.existsSync(candidate));

const fixtureSource = NodePath.join(
  repoRoot,
  "apps",
  "server",
  "src",
  "provider",
  "fixtures",
  "claude-scripted-cli.mjs",
);

/** Copy the scripted CLI into an ASCII-only temp path; Unicode source paths are unreliable through shim chains. */
const makeAsciiFixture = () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-test-"));
  const cli = NodePath.join(directory, "claude-scripted.mjs");
  NodeFS.copyFileSync(fixtureSource, cli);
  return { directory, cli };
};

const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);

const REPLY_TEXT = Array.from(
  { length: 24 },
  (_, index) => `piece-${index.toString(16).padStart(2, "0")}-`,
).join("");

const daemonFrontEnvironment = (overrides: NodeJS.ProcessEnv = {}) => ({
  ...process.env,
  STEGO_PROVCORE_CLAUDE_MODE: "daemon-front",
  ...(pooldPath === undefined ? {} : { STEGO_POOLD_PATH: pooldPath }),
  ...overrides,
});

const defaultModeEnvironment = (overrides: NodeJS.ProcessEnv = {}) => {
  const environment: NodeJS.ProcessEnv = daemonFrontEnvironment(overrides);
  delete environment.STEGO_PROVCORE_CLAUDE_MODE;
  return environment;
};

const layerDaemonFront = (environment: NodeJS.ProcessEnv) =>
  ClaudeDaemonFrontProcess.layer.pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "claude-daemon-front-adapter-test-" }),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Environment, environment)),
  );

const runnerLayer = (environment: NodeJS.ProcessEnv) =>
  ClaudeAdapterV2.layerQueryRunner.pipe(
    Layer.provideMerge(layerDaemonFront(environment)),
    Layer.provide(PortScanner.layerTest),
    Layer.provide(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

/**
 * Yields the runner and the daemon-front service from one shared layer build, so
 * test observations (daemonPid, session state) belong to the same daemon client.
 */
const withRunnerAndDaemonFront = <A, E, R>(
  environment: NodeJS.ProcessEnv,
  body: (
    runner: ClaudeAdapterV2.ClaudeAgentSdkQueryRunner["Service"],
    daemonFront: ClaudeDaemonFrontProcess.ClaudeDaemonFrontProcess["Service"],
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner;
    const daemonFront = yield* ClaudeDaemonFrontProcess.ClaudeDaemonFrontProcess;
    return yield* body(runner, daemonFront);
  }).pipe(Effect.provide(runnerLayer(environment)));

let openCounter = 0;
const openInput = (input: {
  readonly cli: string;
  readonly scenario?: string;
  readonly stderr?: (text: string) => void;
  readonly spawnClaudeCodeProcess?: never;
  readonly pidfile?: string;
}) => {
  openCounter += 1;
  const suffix = `${process.pid}-${openCounter}`;
  return {
    threadId: ThreadId.make(`thread-daemon-front-${suffix}`),
    providerSessionId: ProviderSessionId.make(`provider-session-daemon-front-${suffix}`),
    options: {
      sessionId: `native-session-daemon-front-${suffix}`,
      model: "claude-sonnet-4-6",
      tools: [],
      permissionMode: "bypassPermissions",
      includePartialMessages: true,
      pathToClaudeCodeExecutable: input.cli,
      env: {
        ...process.env,
        STEGO_SCRIPTED_CLAUDE_SCENARIO: input.scenario ?? "integration",
        ...(input.pidfile === undefined ? {} : { STEGO_SCRIPTED_CLAUDE_PIDFILE: input.pidfile }),
      },
      ...(input.stderr === undefined ? {} : { stderr: input.stderr }),
      ...(input.spawnClaudeCodeProcess === undefined
        ? {}
        : { spawnClaudeCodeProcess: input.spawnClaudeCodeProcess }),
    },
  } satisfies ClaudeAdapterV2.ClaudeAgentSdkQueryOpenInput;
};

/**
 * Collects the query messages in the background and resolves once a result frame
 * arrives. Stream.take variants are deliberately avoided: cutting the SDK iterator
 * short calls return() on the Query object, which closes the whole query.
 */
const collectUntilResult = (
  messages: Stream.Stream<
    import("@anthropic-ai/claude-agent-sdk").SDKMessage,
    ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError
  >,
) =>
  Effect.gen(function* () {
    const resultSeen = yield* Deferred.make<void>();
    const collecting = yield* messages.pipe(
      Stream.tap((message) =>
        message.type === "result"
          ? Deferred.succeed(resultSeen, undefined).pipe(Effect.asVoid)
          : Effect.void,
      ),
      Stream.runCollect,
      Effect.forkChild,
    );
    return { resultSeen, collecting };
  });

const userMessage = {
  type: "user",
  message: { role: "user", content: "daemon front integration" },
  parent_tool_use_id: null,
  uuid: "33333333-3333-4333-8333-333333333333",
} as const;

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === "EPERM";
  }
};

const daemonfrontSessionCount = (outcome: string) =>
  Metric.value(
    Metric.withAttributes(
      Metrics.provcoreDaemonfrontSessionsTotal,
      Metrics.metricAttributes({ provider: "claude", outcome }),
    ),
  ).pipe(Effect.map((state) => state.count));

// oxlint-disable stego/no-wall-clock-in-tests, stego/no-polling-loop-in-tests, stego/no-real-time-wait-in-tests -- Process death is an OS event no Deferred or TestClock can observe; bounded polling is the only possible check.
const waitFor = async (predicate: () => boolean, timeoutMs = 10_000) => {
  const started = Date.now();
  for (;;) {
    if (predicate()) return true;
    if (Date.now() - started > timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
// oxlint-enable stego/no-wall-clock-in-tests, stego/no-polling-loop-in-tests, stego/no-real-time-wait-in-tests

/** In-memory stand-in for a user-spawned CLI; proves the custom-spawner escape hatch. */
class TestMemoryClaudeChild extends NodeEvents.EventEmitter {
  readonly stdin = new NodeStream.PassThrough();
  readonly stdout = new NodeStream.PassThrough({ highWaterMark: 1024 * 1024 });
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private stdinBuffer = "";

  constructor() {
    super();
    this.stdin.on("data", (chunk: Buffer) => {
      this.stdinBuffer += chunk.toString("utf8");
      for (;;) {
        const newline = this.stdinBuffer.indexOf("\n");
        if (newline === -1) break;
        const line = this.stdinBuffer.slice(0, newline);
        this.stdinBuffer = this.stdinBuffer.slice(newline + 1);
        if (!line.trim()) continue;
        try {
          const frame = JSON.parse(line) as {
            readonly type?: string;
            readonly request_id?: string;
            readonly request?: { readonly subtype?: string };
          };
          if (frame.type === "control_request" && typeof frame.request_id === "string") {
            this.stdout.write(
              JSON.stringify({
                type: "control_response",
                response: {
                  subtype: "success",
                  request_id: frame.request_id,
                  response:
                    frame.request?.subtype === "initialize"
                      ? { commands: [], hook_on_failure_supported: true, account: {} }
                      : {},
                },
              }) + "\n",
            );
          }
        } catch {}
      }
    });
    this.stdout.on("end", () => {
      queueMicrotask(() => {
        if (!this.killed) {
          this.killed = true;
          this.exitCode = 0;
          this.emit("exit", 0, null);
        }
      });
    });
  }

  kill(signal: NodeJS.Signals = "SIGTERM") {
    if (this.killed) return false;
    this.killed = true;
    this.signalCode = signal;
    queueMicrotask(() => this.emit("exit", null, signal));
    return true;
  }
}

describe.skipIf(pooldPath === undefined || !NodeFS.existsSync(fixtureSource))(
  "ClaudeAdapterV2 daemon-front integration",
  () => {
    it.live("feeds the daemon-reduced stream through the real query runner intact", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(runnerLayer(defaultModeEnvironment())),
        );
        const session = yield* runner.open(openInput({ cli: fixture.cli }));
        yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
        expect(session.reducedOutput).toBe(true);
        const { resultSeen, collecting } = yield* collectUntilResult(session.messages);
        yield* session.offer(userMessage as never);
        yield* Deferred.await(resultSeen).pipe(Effect.timeout("10 seconds"), Effect.orDie);
        yield* session.close;
        const messages = Array.from(yield* Fiber.join(collecting)) as Array<
          Record<string, unknown>
        >;
        expect(messages.at(-1)?.type).toBe("result");
        const deltas = messages.filter(
          (message) =>
            message.type === "stream_event" &&
            (message.event as { type?: string } | undefined)?.type === "content_block_delta" &&
            (message.event as { delta?: { type?: string } } | undefined)?.delta?.type ===
              "text_delta",
        );
        // The reducer coalesced the 24 one-burst hot deltas into fewer marked frames.
        expect(deltas.length).toBeGreaterThan(0);
        expect(deltas.length).toBeLessThan(24);
        expect(deltas.some((message) => Reflect.has(message, "stego_provcore"))).toBe(true);
        const reassembled = deltas
          .map((message) => (message.event as { delta: { text?: string } }).delta.text ?? "")
          .join("");
        expect(reassembled).toBe(REPLY_TEXT);
        const result = messages.at(-1) as { result?: string } | undefined;
        expect(result?.result).toBe(REPLY_TEXT);
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
    );

    it.live("captures the stderr tail for startup-exit diagnostics and the stderr hook", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(runnerLayer(daemonFrontEnvironment())),
        );
        const stderrChunks: Array<string> = [];
        const sessionExit = yield* runner
          .open(
            openInput({
              cli: fixture.cli,
              scenario: "stderr-exit",
              stderr: (text) => stderrChunks.push(text),
            }),
          )
          .pipe(Effect.exit);
        // The CLI exits before its first message: either the open itself fails, or
        // the opened session's message stream does.
        let errorText = "";
        if (sessionExit._tag === "Failure") {
          errorText = String(sessionExit.cause);
        } else {
          const streamExit = yield* Effect.exit(Stream.runDrain(sessionExit.value.messages));
          expect(Exit.isFailure(streamExit)).toBe(true);
          if (Exit.isFailure(streamExit)) errorText = String(streamExit.cause);
          yield* sessionExit.value.close.pipe(Effect.orDie);
        }
        // "EPERM" in the stderr tail selects the permission guidance; without the
        // daemon-front stderr wiring the tail would be empty and the guidance generic.
        expect(errorText).toContain("EPERM");
        expect(stderrChunks.join("")).toContain("scripted startup failure");
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
    );

    it.live("round-trips interrupt control and closes a slow turn without hanging", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(runnerLayer(daemonFrontEnvironment())),
        );
        const session = yield* runner.open(openInput({ cli: fixture.cli, scenario: "slow" }));
        const twoSeen = yield* Deferred.make<void>();
        let frameCount = 0;
        const collecting = yield* session.messages.pipe(
          Stream.tap(() => {
            frameCount += 1;
            return frameCount >= 2
              ? Deferred.succeed(twoSeen, undefined).pipe(Effect.asVoid)
              : Effect.void;
          }),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* session.offer(userMessage as never);
        // Two frames prove stdout flows (init plus first stream event).
        yield* Deferred.await(twoSeen).pipe(Effect.timeout("10 seconds"), Effect.orDie);
        void collecting;
        // The interrupt control request round-trips over daemon-proxied stdin/stdout.
        yield* session.interrupt.pipe(Effect.timeout("10 seconds"), Effect.orDie);
        // Close ends stdin; the slow fixture exits on stdin EOF like the real CLI.
        yield* session.close.pipe(Effect.timeout("10 seconds"), Effect.orDie);
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
    );

    it.live("kills a hung CLI through the daemon when the session closes", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        const pidfile = NodePath.join(fixture.directory, "child.pid");
        const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(runnerLayer(daemonFrontEnvironment())),
        );
        const session = yield* runner.open(
          openInput({ cli: fixture.cli, scenario: "hung", pidfile }),
        );
        yield* session.offer(userMessage as never);
        const spawned = yield* Effect.promise(() =>
          waitFor(() => NodeFS.existsSync(pidfile), 10_000),
        );
        expect(spawned).toBe(true);
        const childPid = Number(NodeFS.readFileSync(pidfile, "utf8"));
        expect(childPid).toBeGreaterThan(0);
        expect(isAlive(childPid)).toBe(true);
        // The hung fixture ignores stdin EOF, so only the abort-driven SIGTERM (or the
        // session terminate after it) can stop it. Close must still complete.
        yield* session.close.pipe(Effect.timeout("15 seconds"), Effect.orDie);
        const reaped = yield* Effect.promise(() => waitFor(() => !isAlive(childPid), 10_000));
        expect(reaped).toBe(true);
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
    );

    it.live("never uses the daemon when a custom spawner is present", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(runnerLayer(daemonFrontEnvironment())),
        );
        const child = new TestMemoryClaudeChild();
        let spawnerCalls = 0;
        const fallbackBefore = yield* daemonfrontSessionCount("legacy_fallback_custom_spawner");
        const session = yield* runner.open({
          ...openInput({ cli: fixture.cli }),
          options: {
            ...openInput({ cli: fixture.cli }).options,
            spawnClaudeCodeProcess: (() => {
              spawnerCalls += 1;
              return child;
            }) as never,
          },
        });
        yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
        const collecting = yield* Stream.runCollect(session.messages).pipe(Effect.forkChild);
        yield* session.offer(userMessage as never);
        child.stdout.write(
          `${JSON.stringify({
            type: "system",
            subtype: "init",
            session_id: "custom-spawner-session",
            uuid: "11111111-1111-4111-8111-111111111111",
            claude_code_version: "2.1.321",
            permissionMode: "bypassPermissions",
            capabilities: [],
            mcp_servers: [],
          })}\n`,
        );
        child.stdout.write(
          `${JSON.stringify({
            type: "result",
            subtype: "success",
            is_error: false,
            duration_ms: 1,
            duration_api_ms: 1,
            num_turns: 1,
            result: "custom",
            session_id: "custom-spawner-session",
            uuid: "11111111-1111-4111-8111-111111111112",
            total_cost_usd: 0,
            usage: {},
            modelUsage: {},
            permission_denials: [],
          })}\n`,
        );
        child.stdout.end();
        const messages = Array.from(yield* Fiber.join(collecting)) as Array<
          Record<string, unknown>
        >;
        expect(spawnerCalls).toBe(1);
        expect(session.reducedOutput).not.toBe(true);
        expect(messages.at(-1)?.type).toBe("result");
        expect(yield* daemonfrontSessionCount("legacy_fallback_custom_spawner")).toBe(
          fallbackBefore + 1,
        );
        // Bytes never crossed the daemon: nothing is reduced and nothing is marked.
        expect(messages.some((message) => Reflect.has(message, "stego_provcore"))).toBe(false);
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
    );

    it.live("falls back to the legacy local spawn when the daemon is unavailable", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        // A missing override falls through to the bundled/source candidates by design.
        // Use an existing non-daemon file so resolution really selects an unavailable
        // binary instead of accidentally finding this worktree's compiled poold.
        const unavailableDaemon = NodePath.join(fixture.directory, "stego-poold-not-a-binary");
        NodeFS.writeFileSync(unavailableDaemon, "not a pool daemon executable\n");
        const environment = daemonFrontEnvironment({ STEGO_POOLD_PATH: unavailableDaemon });
        const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(runnerLayer(environment)),
        );
        const fallbackBefore = yield* daemonfrontSessionCount("legacy_fallback_unavailable");
        const session = yield* runner.open(openInput({ cli: fixture.cli }));
        yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
        const { resultSeen, collecting } = yield* collectUntilResult(session.messages);
        yield* session.offer(userMessage as never);
        yield* Deferred.await(resultSeen).pipe(Effect.timeout("10 seconds"), Effect.orDie);
        yield* session.close;
        const messages = Array.from(yield* Fiber.join(collecting)) as Array<
          Record<string, unknown>
        >;
        expect(messages.at(-1)?.type).toBe("result");
        const deltas = messages.filter(
          (message) =>
            message.type === "stream_event" &&
            (message.event as { type?: string } | undefined)?.type === "content_block_delta",
        );
        // The legacy path delivers the unreduced stream: every hot delta, none marked.
        expect(deltas.length).toBe(24);
        expect(deltas.some((message) => Reflect.has(message, "stego_provcore"))).toBe(false);
        const reassembled = deltas
          .map((message) => (message.event as { delta: { text?: string } }).delta.text ?? "")
          .join("");
        expect(reassembled).toBe(REPLY_TEXT);
        expect(yield* daemonfrontSessionCount("legacy_fallback_unavailable")).toBe(
          fallbackBefore + 1,
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
    );

    it.live("makes daemon death mid-query fatal for the query rather than silent", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        yield* withRunnerAndDaemonFront(daemonFrontEnvironment(), (runner, daemonFront) =>
          Effect.gen(function* () {
            const session = yield* runner.open(openInput({ cli: fixture.cli, scenario: "slow" }));
            const twoSeen = yield* Deferred.make<void>();
            let frameCount = 0;
            const failing = yield* session.messages.pipe(
              Stream.tap(() => {
                frameCount += 1;
                return frameCount >= 2
                  ? Deferred.succeed(twoSeen, undefined).pipe(Effect.asVoid)
                  : Effect.void;
              }),
              Stream.runDrain,
              Effect.exit,
              Effect.forkChild,
            );
            yield* session.offer(userMessage as never);
            // init plus the first stream event prove the child is live mid-turn.
            yield* Deferred.await(twoSeen).pipe(Effect.timeout("10 seconds"), Effect.orDie);
            const pid = yield* daemonFront.daemonPid;
            expect(Option.isSome(pid)).toBe(true);
            if (Option.isSome(pid)) process.kill(pid.value);
            const outcome = yield* Fiber.join(failing).pipe(
              Effect.timeout("10 seconds"),
              Effect.option,
            );
            // The query fails fatally: no silent hang, no clean end-of-stream.
            expect(Option.isSome(outcome)).toBe(true);
            if (Option.isSome(outcome)) {
              expect(Exit.isFailure(outcome.value)).toBe(true);
            }
            yield* session.close.pipe(Effect.orDie);
          }),
        );
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
    );

    it.live("honors off and legacy as complete local-spawn bypasses", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        for (const mode of ["off", "legacy"] as const) {
          yield* withRunnerAndDaemonFront(
            daemonFrontEnvironment({ STEGO_PROVCORE_CLAUDE_MODE: mode }),
            (runner, daemonFront) =>
              Effect.gen(function* () {
                // Disabled sessions never materialize, even when asked directly.
                const opened = yield* daemonFront.openClaudeSession({
                  providerSessionId: `mode-${mode}-probe`,
                });
                expect(Option.isNone(opened)).toBe(true);
                const session = yield* runner.open(openInput({ cli: fixture.cli }));
                yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
                const { resultSeen, collecting } = yield* collectUntilResult(session.messages);
                yield* session.offer(userMessage as never);
                yield* Deferred.await(resultSeen).pipe(Effect.timeout("10 seconds"), Effect.orDie);
                yield* session.close;
                const messages = Array.from(yield* Fiber.join(collecting)) as Array<
                  Record<string, unknown>
                >;
                expect(messages.at(-1)?.type).toBe("result");
                expect(session.reducedOutput).not.toBe(true);
                expect(messages.some((message) => Reflect.has(message, "stego_provcore"))).toBe(
                  false,
                );
                // Zero overhead: the daemon was never even spawned.
                expect(Option.isNone(yield* daemonFront.daemonPid)).toBe(true);
              }),
          );
        }
      }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)), Effect.scoped),
    );

    it.live("drives the full production adapter over the daemon with correct semantics", () =>
      Effect.gen(function* () {
        const fixture = makeAsciiFixture();
        const environment = daemonFrontEnvironment();
        const fileSystem = yield* FileSystem.FileSystem;
        const pathService = yield* Path.Path;
        const attachmentsDir = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-attachments-"),
        );
        const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-daemon-front-cwd-"));
        const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(runnerLayer(environment)),
        );
        const settings = yield* decodeClaudeSettings({
          binaryPath: fixture.cli,
        }).pipe(Effect.orDie);
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapterV2({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings,
          environment,
          attachmentsDir,
          fileSystem,
          path: pathService,
          random: yield* SecureRandom.SecureRandom,
          idAllocator: yield* IdAllocator.IdAllocatorV2,
          queryRunner: runner,
        });
        const modelSelection = {
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          model: "claude-sonnet-4-6",
        } satisfies ModelSelection;
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd,
        });
        const threadId = ThreadId.make("thread-daemon-front-full-adapter");
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-daemon-front-full"),
          modelSelection,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection,
          runtimePolicy,
        });
        const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
        const terminal = yield* Deferred.make<void>();
        const streamFailure = yield* Deferred.make<unknown>();
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              events.push(event);
            }).pipe(
              Effect.andThen(
                event.type === "turn.terminal"
                  ? Deferred.succeed(terminal, undefined)
                  : Effect.void,
              ),
            ),
          ),
          Effect.catch((error) => Deferred.succeed(streamFailure, error).pipe(Effect.asVoid)),
          Effect.forkScoped,
        );
        const now = yield* DateTime.now;
        const attemptId = RunAttemptId.make("attempt-daemon-front-full-adapter");
        const appThread: OrchestrationV2AppThread = {
          createdBy: "user",
          creationSource: "web",
          id: threadId,
          projectId: ProjectId.make("project-daemon-front-full"),
          title: "Daemon front integration",
          providerInstanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        };
        yield* runtime.startTurn({
          appThread,
          threadId,
          runId: RunId.make(`run-${attemptId}`),
          runOrdinal: 1,
          providerTurnOrdinal: 1,
          attemptId,
          rootNodeId: NodeId.make(`node-${attemptId}`),
          providerThread: providerThread as OrchestrationV2ProviderThread,
          message: {
            createdBy: "user",
            creationSource: "web",
            messageId: MessageId.make(`message-${attemptId}`),
            text: "Run the scripted turn.",
            attachments: [],
          },
          modelSelection,
          runtimePolicy,
        });
        const finished = yield* Deferred.await(terminal).pipe(
          Effect.timeout("20 seconds"),
          Effect.option,
        );
        expect(Option.isSome(finished)).toBe(true);
        expect(
          events.some((event) => event.type === "turn.terminal" && event.status === "completed"),
        ).toBe(true);
        // SDK semantic output intact through the full adapter: the coalesced deltas
        // reassemble into the exact assistant text the fixture emitted.
        const assistantTexts = events.flatMap((event) =>
          event.type === "message.updated" &&
          event.message.role === "assistant" &&
          typeof event.message.text === "string"
            ? [event.message.text]
            : [],
        );
        expect(assistantTexts.some((text) => text === REPLY_TEXT)).toBe(true);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            IdAllocator.layer,
            McpProviderSessions.layer,
          ),
        ),
        Effect.scoped,
      ),
    );
  },
);
