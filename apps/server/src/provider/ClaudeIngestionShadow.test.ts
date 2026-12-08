// @effect-diagnostics nodeBuiltinImport:off - integration tests host the SDK's in-memory process transport.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import { query as queryClaude, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import { describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as ClaudeIngestionShadow from "./ClaudeIngestionShadow.ts";
import { makeClaudeSpawnedProcessProxy } from "./ClaudeSpawnedProcessProxy.ts";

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

const layerShadow = (environment: NodeJS.ProcessEnv) =>
  ClaudeIngestionShadow.layer.pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "claude-shadow-test-" })),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(Layer.succeed(HostProcess.Environment, environment)),
  );

const shadowEnvironment = (overrides: NodeJS.ProcessEnv = {}) => ({
  ...process.env,
  STEGO_PROVCORE_CLAUDE_MODE: "shadow",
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
    message: { role: "user", content: "shadow integration" },
    parent_tool_use_id: null,
    uuid: "22222222-2222-4222-8222-222222222222",
  };
}

const driveProductionSdk = async (input: {
  readonly bytes: Buffer;
  readonly shadow: ClaudeIngestionShadow.ClaudeShadowSession;
  readonly corruptAt?: number;
}) => {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-claude-prod-shadow-test-"));
  let child: TestMemoryClaudeChild | undefined;
  const queryRuntime = queryClaude({
    prompt: testPrompt() as never,
    options: {
      model: "claude-sonnet-4-6",
      tools: [],
      permissionMode: "bypassPermissions",
      includePartialMessages: true,
      pathToClaudeCodeExecutable: process.execPath,
      spawnClaudeCodeProcess: () => {
        child = new TestMemoryClaudeChild();
        return child;
      },
      env: { ...process.env, CLAUDE_CONFIG_DIR: home },
    },
  });
  if (child === undefined) throw new Error("test memory child was not installed");
  const activeChild = child;
  let observed = 0;
  ClaudeIngestionShadow.tapClaudeStdoutEmissions(
    activeChild.stdout,
    (chunk) => {
      if (input.corruptAt === undefined) {
        input.shadow.observeStdoutBytes(chunk);
        return;
      }
      const copy = new Uint8Array(chunk);
      const at = input.corruptAt - observed;
      if (at >= 0 && at < copy.byteLength) copy[at] = copy[at]! ^ 1;
      observed += chunk.byteLength;
      input.shadow.observeStdoutBytes(copy);
    },
    input.shadow.observeStdoutEnd,
    () => {},
  );
  await queryRuntime.initializationResult();
  const consume = (async () => {
    for await (const message of queryRuntime) {
      input.shadow.observeSdkMessage(message as SDKMessage);
    }
    input.shadow.observeSdkEnd();
  })();
  activeChild.stdout.write(input.bytes);
  activeChild.stdout.end();
  try {
    await consume;
  } finally {
    input.shadow.endInput();
    try {
      await Promise.resolve(queryRuntime.close?.());
    } catch {}
    try {
      await queryRuntime[Symbol.asyncDispose]?.();
    } catch {}
    NodeFS.rmSync(home, { recursive: true, force: true });
  }
};

const openAndDrive = (input: { readonly corruptAt?: number } = {}) =>
  Effect.gen(function* () {
    const service = yield* ClaudeIngestionShadow.ClaudeIngestionShadow;
    const shadow = yield* service.openClaudeSession({ providerSessionId: "claude-shadow-test" });
    assert.equal(Option.isSome(shadow), true);
    if (Option.isNone(shadow)) throw new Error("shadow session disabled");
    const bytes = NodeFS.readFileSync(corpusPath);
    yield* Effect.promise(() => driveProductionSdk({ bytes, shadow: shadow.value, ...input }));
    yield* shadow.value.awaitSettled;
    return yield* shadow.value.diagnostics;
  });

describe.skipIf(!NodeFS.existsSync(pooldPath) || !NodeFS.existsSync(corpusPath))(
  "ClaudeIngestionShadow",
  () => {
    it.live("is inert when Claude shadow mode is disabled", () =>
      Effect.gen(function* () {
        const service = yield* ClaudeIngestionShadow.ClaudeIngestionShadow;
        const shadow = yield* service.openClaudeSession({ providerSessionId: "disabled" });
        expect(Option.isNone(shadow)).toBe(true);
      }).pipe(
        Effect.provide(layerShadow(shadowEnvironment({ STEGO_PROVCORE_CLAUDE_MODE: "off" }))),
      ),
    );

    it.live("matches reduced and production SDK consumption for a realistic stream", () =>
      Effect.gen(function* () {
        const diagnostics = yield* openAndDrive();
        expect(diagnostics.degradedReason).toBeUndefined();
        expect(diagnostics.divergences).toEqual([]);
        expect(diagnostics.byteFramesSent).toBeGreaterThan(0);
        expect(diagnostics.daemonBatchesObserved).toBeGreaterThan(0);
        expect(diagnostics.sdkMessagesObserved.production).toBeGreaterThan(0);
        expect(diagnostics.sdkMessagesObserved.reduced).toBeGreaterThan(0);
      }).pipe(Effect.provide(layerShadow(shadowEnvironment()))),
    );

    it.live("reports a divergence when daemon input is corrupted", () =>
      Effect.gen(function* () {
        const bytes = NodeFS.readFileSync(corpusPath);
        const textDeltaAt = bytes.indexOf('"type":"text_delta"');
        expect(textDeltaAt).toBeGreaterThan(0);
        const diagnostics = yield* openAndDrive({ corruptAt: textDeltaAt + 24 });
        expect(diagnostics.degradedReason).toBeUndefined();
        expect(diagnostics.divergences.length).toBeGreaterThan(0);
      }).pipe(Effect.provide(layerShadow(shadowEnvironment()))),
    );

    it.live("daemon death degrades only the shadow while production finishes", () =>
      Effect.gen(function* () {
        const diagnostics = yield* openAndDrive();
        expect(diagnostics.degradedReason).toBe("daemon-exited");
        expect(diagnostics.byteChunksObserved).toBeGreaterThan(0);
      }).pipe(
        Effect.provide(layerShadow(shadowEnvironment({ STEGO_POOLD_PATH: process.execPath }))),
      ),
    );

    it.effect("spawn proxy replaces stdout while forwarding lifecycle and stdin", () =>
      Effect.sync(() => {
        const real = new TestMemoryClaudeChild() as never as Parameters<
          typeof makeClaudeSpawnedProcessProxy
        >[0];
        const replacement = new NodeStream.PassThrough();
        const proxy = makeClaudeSpawnedProcessProxy(real, replacement);
        assert.equal(proxy.stdin, real.stdin);
        assert.equal(proxy.stdout, replacement);
        let exited: number | null | undefined;
        proxy.once("exit", (code) => {
          exited = code;
        });
        (real.stdout as NodeStream.PassThrough).end();
        replacement.write("reduced\n");
        assert.equal(replacement.read()?.toString(), "reduced\n");
        assert.equal(proxy.kill("SIGTERM"), true);
        assert.equal(proxy.killed, true);
        assert.equal(typeof exited === "number" || exited === null || exited === undefined, true);
      }),
    );
  },
);
