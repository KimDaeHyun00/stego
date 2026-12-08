// @effect-diagnostics nodeBuiltinImport:off - integration tests host the SDK's in-memory process transport.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import { query as queryClaude } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as ProviderEventLoggers from "@stego-dev/provider-core/server/ProviderEventLoggers";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ClaudeIngestionMirror from "./ClaudeIngestionMirror.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const pooldPath = NodePath.join(
  repoRoot,
  "crates",
  "target",
  "debug",
  HostProcess.Platform.defaultValue() === "win32" ? "stego-poold.exe" : "stego-poold",
);
const corpusPath = NodePath.join(
  repoRoot,
  "crates",
  "provcore",
  "tests",
  "fixtures",
  "claude",
  "fixturestream-first-turn.ndjson",
);

const layerMirror = (environment: NodeJS.ProcessEnv) =>
  ClaudeIngestionMirror.layer.pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "claude-mirror-test-" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Environment, environment)),
  );

const mirrorEnvironment = (overrides: NodeJS.ProcessEnv = {}) => ({
  ...process.env,
  STEGO_PROVCORE_CLAUDE_MODE: "mirror",
  STEGO_POOLD_PATH: pooldPath,
  ...overrides,
});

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
          if (frame.type !== "control_request" || typeof frame.request_id !== "string") continue;
          this.stdout.write(
            JSON.stringify({
              type: "control_response",
              response: {
                subtype: "success",
                request_id: frame.request_id,
                response:
                  frame.request?.subtype === "initialize"
                    ? {
                        commands: [],
                        hook_on_failure_supported: true,
                        plugins_applied: true,
                        account: {},
                      }
                    : {},
              },
            }) + "\n",
          );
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

async function* testPrompt() {
  yield {
    type: "user",
    message: { role: "user", content: "mirror integration" },
    parent_tool_use_id: null,
    uuid: "22222222-2222-4222-8222-222222222222",
  };
}

const makeQuery = (input: {
  readonly mirror: ClaudeIngestionMirror.ClaudeMirrorSession;
  readonly onChild: (child: TestMemoryClaudeChild) => void;
}) => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-claude-mirror-test-"));
  const queryRuntime = queryClaude({
    prompt: testPrompt() as never,
    options: {
      model: "claude-sonnet-4-6",
      tools: [],
      permissionMode: "bypassPermissions",
      includePartialMessages: true,
      pathToClaudeCodeExecutable: process.execPath,
      spawnClaudeCodeProcess: () => {
        const real = new TestMemoryClaudeChild();
        input.onChild(real);
        return input.mirror.wrapSpawnedProcess(real as never);
      },
      env: { ...process.env, CLAUDE_CONFIG_DIR: home },
    },
  });
  return { queryRuntime, home };
};

const closeQuery = async (queryRuntime: unknown, home: string) => {
  const runtime = queryRuntime as {
    readonly close?: () => void | Promise<void>;
    readonly [Symbol.asyncDispose]?: () => void | Promise<void>;
  };
  try {
    await Promise.resolve(runtime.close?.());
  } catch {}
  try {
    await runtime[Symbol.asyncDispose]?.();
  } catch {}
  NodeFS.rmSync(home, { recursive: true, force: true });
};

const driveCorpus = async (
  mirror: ClaudeIngestionMirror.ClaudeMirrorSession,
  bytes: Buffer = NodeFS.readFileSync(corpusPath),
) => {
  let child: TestMemoryClaudeChild | undefined;
  const { queryRuntime, home } = makeQuery({
    mirror,
    onChild: (created) => {
      child = created;
    },
  });
  if (child === undefined) throw new Error("test memory child was not installed");
  const activeChild = child;
  const messages: Array<Record<string, unknown>> = [];
  const consume = (async () => {
    for await (const message of queryRuntime) messages.push(message as Record<string, unknown>);
  })();
  try {
    await queryRuntime.initializationResult();
    activeChild.stdout.write(bytes);
    activeChild.stdout.end();
    await consume;
    return messages;
  } finally {
    await closeQuery(queryRuntime, home);
  }
};

const openSession = Effect.gen(function* () {
  const service = yield* ClaudeIngestionMirror.ClaudeIngestionMirror;
  const opened = yield* service.openClaudeSession({ providerSessionId: "claude-mirror-test" });
  assert.equal(Option.isSome(opened), true);
  if (Option.isNone(opened)) throw new Error("mirror session disabled");
  return { service, mirror: opened.value };
});

describe.skipIf(!NodeFS.existsSync(pooldPath) || !NodeFS.existsSync(corpusPath))(
  "ClaudeIngestionMirror",
  () => {
    it.live("is disabled unless Claude mirror mode is selected", () =>
      Effect.gen(function* () {
        const service = yield* ClaudeIngestionMirror.ClaudeIngestionMirror;
        const opened = yield* service.openClaudeSession({ providerSessionId: "disabled" });
        expect(Option.isNone(opened)).toBe(true);
      }).pipe(
        Effect.provide(layerMirror(mirrorEnvironment({ STEGO_PROVCORE_CLAUDE_MODE: "off" }))),
      ),
    );

    it.live("feeds reduced bytes to the real SDK with control, ordering, and EOF intact", () =>
      Effect.gen(function* () {
        const { mirror } = yield* openSession;
        const messages = yield* Effect.promise(() => driveCorpus(mirror));
        const result = messages.findLast((message) => message.type === "result");
        assert.isDefined(result);
        expect(messages.at(-1)?.type).toBe("result");
        const source = NodeFS.readFileSync(corpusPath, "utf8").trim().split("\n");
        const sourceDeltas = source.filter((line) => line.includes('"content_block_delta"')).length;
        const mirroredDeltas = messages.filter(
          (message) =>
            message.type === "stream_event" &&
            (message.event as { type?: string } | undefined)?.type === "content_block_delta",
        );
        const marked = mirroredDeltas.filter((message) => Reflect.has(message, "stego_provcore"));
        expect(marked.length).toBeGreaterThan(0);
        expect(mirroredDeltas.length).toBeLessThan(sourceDeltas);
        expect(
          mirroredDeltas.some(
            (message) =>
              (message.event as { delta?: { type?: string } }).delta?.type === "input_json_delta" ||
              (message.event as { delta?: { type?: string } }).delta?.type === "signature_delta",
          ),
        ).toBe(false);
        const diagnostics = yield* mirror.diagnostics;
        expect(diagnostics.failed).toBe(false);
        expect(diagnostics.eofSent).toBe(true);
        expect(diagnostics.terminated).toBe(true);
        expect(diagnostics.outputBytesWritten).toBeGreaterThan(0);
        yield* mirror.close;
      }).pipe(Effect.provide(layerMirror(mirrorEnvironment()))),
    );

    it.live(
      "passes compaction and subagent frames through while coalescing only root hot deltas",
      () =>
        Effect.gen(function* () {
          const { mirror } = yield* openSession;
          const sessionId = "mirror-passthrough-session";
          const line = (frame: unknown) => `${JSON.stringify(frame)}\n`;
          const streamEvent = (event: unknown, parentToolUseId: string | null = null) => ({
            type: "stream_event",
            event,
            session_id: sessionId,
            parent_tool_use_id: parentToolUseId,
            uuid: "77777777-7777-4777-8777-777777777777",
          });
          const scenario = Buffer.from(
            [
              streamEvent({
                type: "message_start",
                message: { id: "msg-passthrough", type: "message", role: "assistant", content: [] },
              }),
              streamEvent({
                type: "content_block_start",
                index: 0,
                content_block: { type: "text", text: "" },
              }),
              streamEvent({
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "hel" },
              }),
              streamEvent({
                type: "content_block_delta",
                index: 0,
                delta: { type: "text_delta", text: "lo" },
              }),
              {
                type: "system",
                subtype: "compact_boundary",
                compact_metadata: { trigger: "auto", pre_tokens: 1500, post_tokens: 400 },
                session_id: sessionId,
                uuid: "55555555-5555-4555-8555-555555555555",
              },
              streamEvent(
                {
                  type: "content_block_start",
                  index: 0,
                  content_block: { type: "text", text: "" },
                },
                "toolu_parent",
              ),
              streamEvent(
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "text_delta", text: "subagent-a" },
                },
                "toolu_parent",
              ),
              streamEvent(
                {
                  type: "content_block_delta",
                  index: 0,
                  delta: { type: "text_delta", text: "subagent-b" },
                },
                "toolu_parent",
              ),
              streamEvent({ type: "content_block_stop", index: 0 }),
              {
                type: "result",
                subtype: "success",
                is_error: false,
                result: "done",
                session_id: sessionId,
                uuid: "66666666-6666-4666-8666-666666666666",
              },
            ]
              .map(line)
              .join(""),
            "utf8",
          );
          const messages = yield* Effect.promise(() => driveCorpus(mirror, scenario));
          const compact = messages.find(
            (message) => message.type === "system" && message.subtype === "compact_boundary",
          );
          assert.isDefined(compact);
          const rootDeltas = messages.filter(
            (message) =>
              message.type === "stream_event" &&
              message.parent_tool_use_id === null &&
              (message.event as { type?: string } | undefined)?.type === "content_block_delta",
          );
          expect(rootDeltas.length).toBe(1);
          expect(Reflect.has(rootDeltas[0]!, "stego_provcore")).toBe(true);
          expect((rootDeltas[0]!.event as { delta: { text?: string } }).delta.text).toBe("hello");
          const subagentDeltas = messages.filter(
            (message) =>
              message.type === "stream_event" &&
              message.parent_tool_use_id === "toolu_parent" &&
              (message.event as { type?: string } | undefined)?.type === "content_block_delta",
          );
          expect(subagentDeltas.length).toBe(2);
          expect(subagentDeltas.some((message) => Reflect.has(message, "stego_provcore"))).toBe(
            false,
          );
          expect(
            subagentDeltas.map(
              (message) => (message.event as { delta: { text?: string } }).delta.text,
            ),
          ).toEqual(["subagent-a", "subagent-b"]);
          expect(messages.at(-1)?.type).toBe("result");
          yield* mirror.close;
        }).pipe(Effect.provide(layerMirror(mirrorEnvironment()))),
    );

    it.live("production query runner wiring replaces stdout without touching stdin control", () =>
      Effect.gen(function* () {
        const environment = mirrorEnvironment();
        const runner = yield* ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.pipe(
          Effect.provide(
            ClaudeAdapterV2.layerQueryRunner.pipe(
              Layer.provideMerge(layerMirror(environment)),
              Layer.provide(PortScanner.layerTest),
            ),
          ),
          Effect.provideService(
            ProviderEventLoggers.ProviderEventLoggers,
            ProviderEventLoggers.NoOpProviderEventLoggers,
          ),
          Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const child = new TestMemoryClaudeChild();
        const session = yield* runner.open({
          threadId: ThreadId.make("thread-claude-mirror-runner"),
          providerSessionId: ProviderSessionId.make("provider-session-claude-mirror-runner"),
          options: {
            model: "claude-sonnet-4-6",
            tools: [],
            permissionMode: "bypassPermissions",
            sessionId: "mirror-runner-native-session",
            includePartialMessages: true,
            pathToClaudeCodeExecutable: "claude.js",
            spawnClaudeCodeProcess: () => child as never,
            env: environment,
          },
        });
        const collecting = yield* Stream.runCollect(session.messages).pipe(Effect.forkChild);
        yield* session.offer({
          type: "user",
          message: { role: "user", content: "mirror query runner integration" },
          parent_tool_use_id: null,
          uuid: "33333333-3333-4333-8333-333333333333",
        } as never);
        child.stdout.write(NodeFS.readFileSync(corpusPath));
        child.stdout.end();
        const messages = Array.from(yield* Fiber.join(collecting)) as Array<
          Record<string, unknown>
        >;
        expect(messages.at(-1)?.type).toBe("result");
        const mirroredDeltas = messages.filter(
          (message) =>
            message.type === "stream_event" &&
            (message.event as { type?: string } | undefined)?.type === "content_block_delta",
        );
        expect(mirroredDeltas.some((message) => Reflect.has(message, "stego_provcore"))).toBe(true);
        expect(child.exitCode).toBe(0);
        yield* session.close;
      }),
    );

    it.live("daemon death is session-fatal and later sessions use legacy ingestion", () =>
      Effect.gen(function* () {
        const { service, mirror } = yield* openSession;
        let child: TestMemoryClaudeChild | undefined;
        const { queryRuntime, home } = makeQuery({
          mirror,
          onChild: (created) => {
            child = created;
          },
        });
        assert.isDefined(child);
        const consume = (async () => {
          for await (const _message of queryRuntime) {
            // The session is expected to fail before EOF.
          }
        })();
        yield* Effect.promise(() => queryRuntime.initializationResult());
        const pid = yield* service.daemonPid;
        assert.equal(Option.isSome(pid), true);
        if (Option.isSome(pid)) process.kill(pid.value);
        const exit = yield* Effect.exit(
          Effect.promise(() => consume).pipe(Effect.timeout("5 seconds")),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        const diagnostics = yield* mirror.diagnostics;
        expect(diagnostics.failed).toBe(true);
        expect(diagnostics.failureReason).toContain("daemon-exited");
        const second = yield* service.openClaudeSession({ providerSessionId: "after-death" });
        expect(Option.isNone(second)).toBe(true);
        child?.kill("SIGKILL");
        yield* Effect.promise(() => closeQuery(queryRuntime, home));
      }).pipe(Effect.provide(layerMirror(mirrorEnvironment()))),
    );
  },
);
