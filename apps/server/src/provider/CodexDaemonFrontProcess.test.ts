// @effect-diagnostics nodeBuiltinImport:off - mode resolution and fake-poold ingestion tests need no real daemon binary.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as CodexClient from "effect-codex-app-server/client";
import type * as CodexProtocol from "effect-codex-app-server/protocol";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, describe, vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as CodexDaemonFrontProcess from "./CodexDaemonFrontProcess.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const isWindows = HostProcess.Platform.defaultValue() === "win32";
const executableName = (base: string) => (isWindows ? `${base}.exe` : base);
const pooldPath = [
  NodePath.join(repoRoot, "crates", "target", "debug", executableName("stego-poold")),
  NodePath.join(repoRoot, "crates", "target", "release", executableName("stego-poold")),
].find((candidate) => NodeFS.existsSync(candidate));

// M16: daemon-front is the default codex process plane. An unset mode variable
// selects it; only the explicit escape hatches and the exclusive experimental
// modes disable it.
describe("codexDaemonFrontModeEnabled", () => {
  it.effect("unset mode enables daemon-front (default-on)", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled(undefined), true);
    }),
  );
  it.effect("explicit daemon-front enables daemon-front", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("daemon-front"), true);
    }),
  );
  it.effect("off disables daemon-front completely", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("off"), false);
    }),
  );
  it.effect("legacy forces the local spawn plane", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("legacy"), false);
    }),
  );
  it.effect("empty string does not enable daemon-front", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled(""), false);
    }),
  );
  it.effect("mirror and shadow stay exclusive experimental modes", () =>
    Effect.sync(() => {
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("mirror"), false);
      assert.equal(CodexDaemonFrontProcess.codexDaemonFrontModeEnabled("shadow"), false);
    }),
  );
});

const layerForMode = (mode: string | undefined, extraEnv: NodeJS.ProcessEnv = {}) =>
  CodexDaemonFrontProcess.layer.pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), { prefix: "codex-daemon-front-mode-test-" }),
    ),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(
      Layer.succeed(HostProcess.Environment, {
        ...process.env,
        ...(mode === undefined
          ? (() => {
              const env = { ...process.env };
              delete env.STEGO_PROVCORE_MODE;
              return env;
            })()
          : { STEGO_PROVCORE_MODE: mode }),
        ...(pooldPath === undefined ? {} : { STEGO_POOLD_PATH: pooldPath }),
        ...extraEnv,
      }),
    ),
  );

const serviceModeEnabled = (mode: string | undefined) =>
  Effect.gen(function* () {
    const service = yield* CodexDaemonFrontProcess.CodexDaemonFrontProcess;
    return service.modeEnabled;
  }).pipe(Effect.provide(layerForMode(mode)), Effect.scoped);

describe("CodexDaemonFrontProcess mode resolution", () => {
  it.effect("service is mode-enabled with the variable unset", () =>
    Effect.gen(function* () {
      assert.equal(yield* serviceModeEnabled(undefined), true);
    }),
  );
  it.effect("service is mode-enabled with explicit daemon-front", () =>
    Effect.gen(function* () {
      assert.equal(yield* serviceModeEnabled("daemon-front"), true);
    }),
  );
  it.effect("service is disabled with off", () =>
    Effect.gen(function* () {
      assert.equal(yield* serviceModeEnabled("off"), false);
    }),
  );
  it.effect("service is disabled with legacy", () =>
    Effect.gen(function* () {
      assert.equal(yield* serviceModeEnabled("legacy"), false);
    }),
  );
  it.effect("disabled service opens no session and reports no daemon pid", () =>
    Effect.gen(function* () {
      const service = yield* CodexDaemonFrontProcess.CodexDaemonFrontProcess;
      assert.equal(service.modeEnabled, false);
      assert.equal(Option.isNone(yield* service.daemonPid), true);
      const opened = yield* service
        .openCodexSession({ providerSessionId: "mode-test-disabled", argv: ["missing"] })
        .pipe(Effect.scoped);
      assert.equal(Option.isNone(opened), true);
    }).pipe(Effect.provide(layerForMode("off"))),
  );
});

const makeFakePoold = Effect.fnUntraced(function* (scriptBody: string) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-fake-codex-poold-"));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => NodeFS.rmSync(directory, { recursive: true, force: true })).pipe(
      Effect.ignore,
    ),
  );
  const scriptPath = NodePath.join(directory, "fake-poold.mjs");
  NodeFS.writeFileSync(scriptPath, scriptBody, "utf8");
  return { directory, scriptPath };
});

const FAKE_POOLD_RAW_EVENTS_SCRIPT = `
import * as fs from "node:fs";
const creditLogPath = process.env.FAKE_POOLD_CREDIT_LOG;
const mode = process.env.FAKE_POOLD_MODE ?? "normal";
let rest = "";
const write = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  rest += chunk;
  const lines = rest.split("\\n");
  rest = lines.pop() ?? "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.type === "hello") {
      write({
        type: "hello",
        id: msg.id,
        protocolVersion: 1,
        capabilities: ["prov-process", "prov-process-stats", "prov-process-codex"],
      });
    } else if (msg.type === "provSpawn") {
      write({
        type: "provSpawned",
        id: msg.id,
        sessionId: msg.sessionId,
        pid: 42424,
        jobProtected: false,
      });
      if (mode === "missing-json") {
        write({
          type: "provEvents",
          sessionId: msg.sessionId,
          batchSeq: 1,
          events: [{ kind: "raw" }],
        });
        continue;
      }
      const rawFrames = [
        {
          method: "custom/event",
          params: {
            text: "line1\\nline2\\t\\"quoted\\"\\\\ctrl\\u0007한글🚀",
            counts: [0, -0, 1, 42, 123456789, -99.5, true, false, null],
            nested: { ok: true, empty: [] },
          },
        },
        {
          method: "custom/second",
          params: { seq: 2, tag: "second-raw" },
        },
      ];
      const batchLine =
        '{"type":"provEvents","sessionId":' +
        JSON.stringify(msg.sessionId) +
        ',"batchSeq":1,"events":[' +
        '{"kind":"raw","json":' +
        JSON.stringify(rawFrames[0]) +
        '},' +
        JSON.stringify({ kind: "textInc", stream: "agent", turnId: "t1", itemId: "m1", text: "hello ", seq: 1 }) +
        ',{"kind":"raw","json":' +
        JSON.stringify(rawFrames[1]) +
        '},' +
        JSON.stringify({ kind: "outInc", turnId: "t1", itemId: "c1", text: "out\\n" }) +
        ']}';
      process.stdout.write(batchLine + "\\n");
    } else if (msg.type === "provCredit") {
      if (creditLogPath) {
        fs.appendFileSync(creditLogPath, String(msg.bytes) + "\\n");
      }
      write({
        type: "provEvents",
        sessionId: msg.sessionId,
        batchSeq: 2,
        events: [{ kind: "terminated", error: { tag: "inputStreamEnded", message: "eof" } }],
      });
      write({ type: "provStderrEof", sessionId: msg.sessionId });
      write({ type: "provExit", sessionId: msg.sessionId, exitCode: 0, signalCode: null });
    } else if (msg.type === "provTerminate") {
      write({ type: "provTerminated", id: msg.id, sessionId: msg.sessionId });
    } else if (msg.type === "provKill") {
      write({ type: "ok", id: msg.id });
    }
  }
});
`;

const runFakePooldSession = (options: {
  readonly captureRawLines: boolean;
  readonly fakeMode?: "normal" | "missing-json";
}) =>
  Effect.gen(function* () {
    const { directory, scriptPath } = yield* makeFakePoold(FAKE_POOLD_RAW_EVENTS_SCRIPT);
    const creditLogPath = NodePath.join(directory, "credits.log");
    const env: NodeJS.ProcessEnv = {
      STEGO_POOLD_PATH: process.execPath,
      FAKE_POOLD_CREDIT_LOG: creditLogPath,
      ...(options.fakeMode === undefined ? {} : { FAKE_POOLD_MODE: options.fakeMode }),
      ...(options.captureRawLines
        ? { STEGO_PROVCORE_CAPTURE_RAW_LINES: "1" }
        : { STEGO_PROVCORE_CAPTURE_RAW_LINES: "0", STEGO_PROVCORE_RAW_LOG: "0" }),
    };

    const layerFakeSpawner = Layer.effect(
      ChildProcessSpawner.ChildProcessSpawner,
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        return ChildProcessSpawner.make(() =>
          spawner.spawn(
            ChildProcess.make(process.execPath, [scriptPath], {
              env: { ...process.env, ...env },
              stdin: { stream: "pipe", endOnDone: false },
              stdout: "pipe",
              stderr: "pipe",
            }),
          ),
        );
      }),
    ).pipe(Layer.provide(NodeChildProcessSpawner.layer));

    const testLayer = CodexDaemonFrontProcess.layer.pipe(
      Layer.provideMerge(PooldBinary.layer),
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "codex-daemon-front-raw-test-" }),
      ),
      Layer.provide(layerFakeSpawner),
      Layer.provideMerge(NodeServices.layer),
      Layer.provideMerge(
        Layer.succeed(HostProcess.Environment, {
          ...process.env,
          STEGO_PROVCORE_MODE: "daemon-front",
          ...env,
        }),
      ),
    );

    return yield* Effect.gen(function* () {
      const service = yield* CodexDaemonFrontProcess.CodexDaemonFrontProcess;
      const opened = yield* service.openCodexSession({
        providerSessionId: `raw-bypass-${options.captureRawLines ? "on" : "off"}`,
        argv: ["fake-codex"],
      });
      assert.equal(Option.isSome(opened), true);
      if (Option.isNone(opened)) throw new Error("Expected daemon-front session");

      const protocolLogs: Array<CodexProtocol.CodexAppServerProtocolLogEvent> = [];
      const notifications: Array<{ readonly method: string; readonly params: unknown }> = [];
      const textEvents: Array<unknown> = [];
      const outputEvents: Array<unknown> = [];
      const client = yield* CodexClient.make(
        opened.value.stdio,
        {
          incoming: "external",
          logIncoming: true,
          logger: (event) =>
            Effect.sync(() => {
              protocolLogs.push(event);
            }),
        },
        opened.value.terminationError,
      );
      yield* client.handleUnknownServerNotification((method, params) =>
        Effect.sync(() => {
          notifications.push({ method, params });
        }),
      );
      yield* opened.value.mirror.handleTextIncrement((event) =>
        Effect.sync(() => {
          textEvents.push(event);
        }),
      );
      yield* opened.value.mirror.handleOutputIncrement((event) =>
        Effect.sync(() => {
          outputEvents.push(event);
        }),
      );

      const parseSpy = vi.spyOn(JSON, "parse");
      try {
        yield* opened.value.attach(client);
        const exit = yield* Effect.exit(client.awaitTermination.pipe(Effect.timeout("5 seconds")));
        const creditBytes = NodeFS.existsSync(creditLogPath)
          ? NodeFS.readFileSync(creditLogPath, "utf8")
              .trim()
              .split(/\r?\n/u)
              .filter(Boolean)
              .map(Number)
          : [];
        return {
          // The daemon can parse unrelated control envelopes while the spy is installed.
          rawFrameParses: parseSpy.mock.calls
            .map(([line]) => line)
            .filter((line) => line.startsWith('{"method":"custom/')),
          protocolLogs,
          notifications,
          textEvents,
          outputEvents,
          creditBytes,
          exit,
        };
      } finally {
        parseSpy.mockRestore();
      }
    }).pipe(Effect.provide(testLayer), Effect.scoped);
  });

describe("CodexDaemonFrontProcess raw JSON fast-path", () => {
  it.live(
    "skips raw splice scanning and secondary JSON.parse when raw logger is inactive while matching full results and byte credits",
    () =>
      Effect.gen(function* () {
        const fast = yield* runFakePooldSession({ captureRawLines: false });
        const raw = yield* runFakePooldSession({ captureRawLines: true });

        // Both routes deliver identical routed events, increments, and exact credit byte accounting.
        assert.deepEqual(fast.notifications, raw.notifications);
        assert.deepEqual(fast.textEvents, raw.textEvents);
        assert.deepEqual(fast.outputEvents, raw.outputEvents);
        assert.deepEqual(fast.creditBytes, raw.creditBytes);
        assert.equal(fast.notifications.length, 2);
        assert.equal(fast.creditBytes.length, 1);
        assert.isAbove(fast.creditBytes[0]!, 0);

        // With raw logger off, PooldClient parses NDJSON once and CodexDaemonFrontProcess skips
        // the 2 secondary JSON.parse calls for the 2 raw frames.
        assert.deepEqual(fast.rawFrameParses, []);
        assert.deepEqual(
          raw.rawFrameParses,
          raw.notifications.map((event) => JSON.stringify(event)),
        );

        // Decoded protocol logs stay identical; raw stage logs are emitted only when enabled.
        const fastDecodedLogs = fast.protocolLogs.filter((entry) => entry.stage === "decoded");
        const rawDecodedLogs = raw.protocolLogs.filter((entry) => entry.stage === "decoded");
        assert.deepEqual(fastDecodedLogs, rawDecodedLogs);
        assert.equal(fast.protocolLogs.filter((entry) => entry.stage === "raw").length, 0);
        assert.equal(raw.protocolLogs.filter((entry) => entry.stage === "raw").length, 2);
      }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );

  it.live("fails the session cleanly when a raw event omits its parsed json payload", () =>
    Effect.gen(function* () {
      const result = yield* runFakePooldSession({
        captureRawLines: false,
        fakeMode: "missing-json",
      });
      assert.equal(Exit.isFailure(result.exit), true);
      if (Exit.isFailure(result.exit)) {
        assert.match(Cause.pretty(result.exit.cause), /missing raw json payload/u);
      }
    }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
  );
});
