// @effect-diagnostics nodeBuiltinImport:off - integration tests drive the real Rust daemon and fixture child.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeStream from "node:stream";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import { assert, describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as Metrics from "../observability/Metrics.ts";
import * as PooldBinary from "../pool/PooldBinary.ts";
import * as ClaudeDaemonFrontProcess from "./ClaudeDaemonFrontProcess.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const isWindows = HostProcess.Platform.defaultValue() === "win32";
const executableName = (base: string) => (isWindows ? `${base}.exe` : base);
const firstExisting = (base: string) =>
  [
    NodePath.join(repoRoot, "crates", "target", "debug", executableName(base)),
    NodePath.join(repoRoot, "crates", "target", "release", executableName(base)),
  ].find((candidate) => NodeFS.existsSync(candidate));
const pooldPath = firstExisting("stego-poold");
const fixturePath = firstExisting("prov-fixture-cli");

const layerService = ClaudeDaemonFrontProcess.layer.pipe(
  Layer.provideMerge(PooldBinary.layer),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "claude-daemon-front-test-" }),
  ),
  Layer.provideMerge(NodeServices.layer),
  Layer.provideMerge(
    Layer.succeed(HostProcess.Environment, {
      ...process.env,
      STEGO_PROVCORE_CLAUDE_MODE: "daemon-front",
      ...(pooldPath === undefined ? {} : { STEGO_POOLD_PATH: pooldPath }),
    }),
  ),
);

const openSession = Effect.gen(function* () {
  const service = yield* ClaudeDaemonFrontProcess.ClaudeDaemonFrontProcess;
  const opened = yield* service.openClaudeSession({ providerSessionId: "daemon-front-test" });
  assert.equal(Option.isSome(opened), true);
  if (Option.isNone(opened)) throw new Error("daemon-front session unavailable");
  return { service, session: opened.value };
});

const unabortedSignal = new AbortController().signal;

const fixtureSpawn = (args: ReadonlyArray<string>) => ({
  command: fixturePath ?? "missing-prov-fixture-cli",
  args: [...args],
  env: process.env,
  signal: unabortedSignal,
});

const collectStdout = (stdout: NodeStream.Readable) =>
  (async () => {
    const chunks: Array<Buffer> = [];
    for await (const chunk of stdout) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  })();

const exitPromise = (processProxy: ClaudeDaemonFrontProcess.ClaudeDaemonFrontSpawnedProcess) =>
  new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    processProxy.once("exit", (code, signal) => resolve({ code, signal }));
  });

const errorPromise = (processProxy: ClaudeDaemonFrontProcess.ClaudeDaemonFrontSpawnedProcess) =>
  new Promise<Error>((resolve) => {
    processProxy.once("error", resolve);
  });

const writeStdin = async (stdin: NodeStream.Writable, bytes: string) =>
  new Promise<void>((resolve, reject) => {
    stdin.write(Buffer.from(bytes), (error) => (error ? reject(error) : resolve()));
  });

const endStdin = async (stdin: NodeStream.Writable) =>
  new Promise<void>((resolve, reject) => {
    stdin.end((error?: Error | null) => (error ? reject(error) : resolve()));
  });

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const counterCount = (
  metric: typeof Metrics.provcoreDaemonfrontBytesTotal,
  attributes: Readonly<Record<string, unknown>>,
) =>
  Metric.value(Metric.withAttributes(metric, Metrics.metricAttributes(attributes))).pipe(
    Effect.map((state) => state.count),
  );

const daemonfrontSessionCount = (outcome: string) =>
  counterCount(Metrics.provcoreDaemonfrontSessionsTotal, { provider: "claude", outcome });
const daemonfrontFatalCount = (reason: string) =>
  counterCount(Metrics.provcoreDaemonfrontFatalTotal, { provider: "claude", reason });
const daemonfrontByteCount = (direction: "raw_in" | "reduced_out") =>
  counterCount(Metrics.provcoreDaemonfrontBytesTotal, { provider: "claude", direction });
const daemonfrontCreditStallCount = counterCount(Metrics.provcoreDaemonfrontCreditStallTotal, {
  provider: "claude",
});

describe.skipIf(pooldPath === undefined || fixturePath === undefined)(
  "ClaudeDaemonFrontProcess",
  () => {
    it.live("spawns a fixture child, exposes pid, reduces stdout, and propagates exit", () =>
      Effect.gen(function* () {
        const openedBefore = yield* daemonfrontSessionCount("opened");
        const { session } = yield* openSession;
        const spawned = deferred<ClaudeDaemonFrontProcess.ClaudeDaemonFrontSpawnedAck>();
        const stderrClosed = deferred<void>();
        const processProxy = session.spawn(fixtureSpawn(["emit-stream", "80"]), {
          onSpawned: spawned.resolve,
          onStderrClose: stderrClosed.resolve,
        });
        assert.isDefined(processProxy);
        if (processProxy === undefined) return;
        const stdout = collectStdout(processProxy.stdout);
        const exited = exitPromise(processProxy);
        const ack = yield* Effect.promise(() => spawned.promise);
        expect(ack.pid).toBeGreaterThan(0);
        expect(processProxy.pid).toBe(ack.pid);
        expect(processProxy.jobProtected).toBe(ack.jobProtected);
        const bytes = yield* Effect.promise(() => stdout);
        const text = bytes.toString("utf8");
        expect(text).toContain("stego_provcore");
        expect(text).toContain("content_block_delta");
        expect(bytes.byteLength).toBeLessThan(80 * 250);
        expect(yield* Effect.promise(() => exited)).toEqual({ code: 0, signal: null });
        yield* Effect.promise(() => stderrClosed.promise);
        const diagnostics = yield* session.diagnostics;
        expect(diagnostics.processes[0]?.reducerTerminated).toBe(true);
        expect(diagnostics.processes[0]?.finished).toBe(true);
        yield* session.close;
        expect(yield* daemonfrontSessionCount("opened")).toBe(openedBefore + 1);
      }).pipe(Effect.provide(layerService)),
    );

    it.live("preserves stdin write order and closes stdin exactly once", () =>
      Effect.gen(function* () {
        const { session } = yield* openSession;
        const stderrClosed = deferred<void>();
        let stderrText = "";
        const processProxy = session.spawn(fixtureSpawn(["verify-stdin-order"]), {
          onStderrText: (text) => {
            stderrText += text;
          },
          onStderrClose: stderrClosed.resolve,
        });
        assert.isDefined(processProxy);
        if (processProxy === undefined) return;
        const exited = exitPromise(processProxy);
        for (let index = 0; index < 12; index += 1) {
          yield* Effect.promise(() => writeStdin(processProxy.stdin, `w${index} `));
        }
        yield* Effect.promise(() => endStdin(processProxy.stdin));
        expect(yield* Effect.promise(() => exited)).toEqual({ code: 3, signal: null });
        yield* Effect.promise(() => stderrClosed.promise);
        expect(stderrText).toContain(
          `stdin-order ${Array.from({ length: 12 }, (_, index) => `w${index}`).join(",")}`,
        );
        const diagnostics = yield* session.diagnostics;
        expect(diagnostics.processes[0]?.stdinFramesSent).toBe(12);
        expect(diagnostics.processes[0]?.stdinCloseSent).toBe(true);
        yield* session.close;
      }).pipe(Effect.provide(layerService)),
    );

    it.live("forwards kill without losing pending reduced deltas", () =>
      Effect.gen(function* () {
        const { session } = yield* openSession;
        const emitDone = deferred<void>();
        let stderrText = "";
        const processProxy = session.spawn(fixtureSpawn(["emit-then-sleep", "8"]), {
          onStderrText: (text) => {
            stderrText += text;
            if (stderrText.includes("emit-done")) emitDone.resolve();
          },
        });
        assert.isDefined(processProxy);
        if (processProxy === undefined) return;
        const stdout = collectStdout(processProxy.stdout);
        const exited = exitPromise(processProxy);
        yield* Effect.promise(() => emitDone.promise);
        expect(processProxy.kill("SIGKILL")).toBe(true);
        yield* Effect.promise(() => exited);
        const output = yield* Effect.promise(() => stdout);
        expect(output.toString("utf8")).toContain("pending");
        const diagnostics = yield* session.diagnostics;
        expect(diagnostics.processes[0]?.exitReceived).toBe(true);
        expect(diagnostics.processes[0]?.reducerTerminated).toBe(true);
        yield* session.close;
      }).pipe(Effect.provide(layerService)),
    );

    it.live("forwards stderr losslessly and drains the final partial stdout line before EOF", () =>
      Effect.gen(function* () {
        const { session } = yield* openSession;
        const stderrClosed = deferred<void>();
        const stderrChunks: Array<Buffer> = [];
        const stderrPayload = "stderr-payload-한글-✓-no-trailing-newline";
        const stderrProcess = session.spawn(fixtureSpawn(["stderr", stderrPayload]), {
          onStderrBytes: (bytes) => stderrChunks.push(Buffer.from(bytes)),
          onStderrClose: stderrClosed.resolve,
        });
        assert.isDefined(stderrProcess);
        if (stderrProcess === undefined) return;
        yield* Effect.promise(() => exitPromise(stderrProcess));
        yield* Effect.promise(() => stderrClosed.promise);
        expect(Buffer.concat(stderrChunks).toString("utf8")).toBe(stderrPayload);

        const eofProcess = session.spawn(fixtureSpawn(["emit-eof-tail"]));
        assert.isDefined(eofProcess);
        if (eofProcess === undefined) return;
        const output = yield* Effect.promise(() => collectStdout(eofProcess.stdout));
        expect(output.toString("utf8")).toContain("alpha-omega-5");
        expect(yield* Effect.promise(() => exitPromise(eofProcess))).toEqual({
          code: 0,
          signal: null,
        });
        yield* session.close;
      }).pipe(Effect.provide(layerService)),
    );

    it.live("a slow stdout consumer triggers credit backpressure, not a session fatal", () =>
      Effect.gen(function* () {
        const rawBefore = yield* daemonfrontByteCount("raw_in");
        const reducedBefore = yield* daemonfrontByteCount("reduced_out");
        const stallsBefore = yield* daemonfrontCreditStallCount;
        const { session } = yield* openSession;
        const processProxy = session.spawn(fixtureSpawn(["echo"]));
        assert.isDefined(processProxy);
        if (processProxy === undefined) return;
        const padding = "x".repeat(4096);
        const payload = Array.from(
          { length: 900 },
          (_, index) =>
            `${JSON.stringify({ type: "system", subtype: "status", status: "noop", uuid: `u-${index}`, padding })}
`,
        ).join("");
        // Roughly 3.7 MiB of raw passthrough output — nearly twice the 2 MiB
        // initial credit window, so completion is impossible unless credit
        // replenishment flows end to end. Under the pre-credit design this
        // exact input was a guaranteed 8-batch-overflow session fatal.
        const stdout = collectStdout(processProxy.stdout);
        const exited = exitPromise(processProxy);
        for (let offset = 0; offset < payload.length; offset += 64 * 1024) {
          yield* Effect.promise(() =>
            writeStdin(processProxy.stdin, payload.slice(offset, offset + 64 * 1024)),
          );
        }
        yield* Effect.promise(() => endStdin(processProxy.stdin));
        const output = yield* Effect.promise(() => stdout);
        expect(output.toString("utf8")).toBe(payload);
        expect(yield* Effect.promise(() => exited)).toEqual({ code: 0, signal: null });
        const diagnostics = yield* session.diagnostics;
        const processDiagnostics = diagnostics.processes[0];
        expect(processDiagnostics?.failed).toBe(false);
        expect(processDiagnostics?.outputOverflows).toBe(0);
        expect(processDiagnostics?.outputBytesWritten).toBe(payload.length);
        expect(processDiagnostics?.finished).toBe(true);
        yield* session.close;
        expect(yield* daemonfrontByteCount("raw_in")).toBe(rawBefore + payload.length);
        expect(yield* daemonfrontByteCount("reduced_out")).toBe(reducedBefore + payload.length);
        expect(yield* daemonfrontCreditStallCount).toBeGreaterThan(stallsBefore);
      }).pipe(Effect.provide(layerService)),
    );

    it.live("makes daemon death session-fatal and refuses later daemon-front sessions", () =>
      Effect.gen(function* () {
        const daemonDeathsBefore = yield* daemonfrontFatalCount("daemon_death");
        const { service, session } = yield* openSession;
        const spawned = deferred<ClaudeDaemonFrontProcess.ClaudeDaemonFrontSpawnedAck>();
        const processProxy = session.spawn(fixtureSpawn(["sleep"]), { onSpawned: spawned.resolve });
        assert.isDefined(processProxy);
        if (processProxy === undefined) return;
        const failed = errorPromise(processProxy);
        yield* Effect.promise(() => spawned.promise);
        const pid = yield* service.daemonPid;
        assert.equal(Option.isSome(pid), true);
        if (Option.isSome(pid)) process.kill(pid.value);
        const error = yield* Effect.promise(() => failed);
        expect(error.message).toContain("daemon-exited");
        const diagnostics = yield* session.diagnostics;
        expect(diagnostics.processes[0]?.failed).toBe(true);
        expect(diagnostics.processes[0]?.failureReason).toContain("daemon-exited");
        const reopened = yield* service.openClaudeSession({
          providerSessionId: "after-daemon-death",
        });
        expect(Option.isNone(reopened)).toBe(true);
        expect(yield* daemonfrontFatalCount("daemon_death")).toBe(daemonDeathsBefore + 1);
        yield* session.close;
      }).pipe(Effect.provide(layerService)),
    );

    it.live("close uses correlated terminate for an active daemon child", () =>
      Effect.gen(function* () {
        const { session } = yield* openSession;
        const spawned = deferred<ClaudeDaemonFrontProcess.ClaudeDaemonFrontSpawnedAck>();
        const processProxy = session.spawn(fixtureSpawn(["sleep"]), { onSpawned: spawned.resolve });
        assert.isDefined(processProxy);
        if (processProxy === undefined) return;
        yield* Effect.promise(() => spawned.promise);
        const stdout = collectStdout(processProxy.stdout);
        const exit = exitPromise(processProxy);
        yield* session.close;
        yield* Effect.promise(() => stdout);
        // The daemon intentionally omits provExit for correlated terminate, but the
        // SDK child-process contract still requires the proxy itself to finish.
        expect(yield* Effect.promise(() => exit)).toEqual({ code: null, signal: "SIGKILL" });
        const diagnostics = yield* session.diagnostics;
        expect(diagnostics.processes[0]?.finished).toBe(true);
        expect(diagnostics.processes[0]?.failed).toBe(false);
        expect(diagnostics.processes[0]?.exitReceived).toBe(false);
      }).pipe(Effect.provide(layerService)),
    );

    it.live("turns daemon spawn failure into a process error with no pid", () =>
      Effect.gen(function* () {
        const spawnFailuresBefore = yield* daemonfrontSessionCount("spawn_failed");
        const fatalSpawnFailuresBefore = yield* daemonfrontFatalCount("spawn_failure");
        const { session } = yield* openSession;
        const processProxy = session.spawn({
          command: NodePath.join(repoRoot, "definitely-not-a-provider-binary"),
          args: [],
          env: process.env,
          signal: unabortedSignal,
        });
        assert.isDefined(processProxy);
        if (processProxy === undefined) return;
        const error = yield* Effect.promise(() => errorPromise(processProxy));
        expect(error.message).toContain("spawn failed");
        expect(processProxy.pid).toBeUndefined();
        const diagnostics = yield* session.diagnostics;
        expect(diagnostics.processes[0]?.failed).toBe(true);
        expect(diagnostics.processes[0]?.failureReason).toContain("spawn failed");
        expect(yield* daemonfrontSessionCount("spawn_failed")).toBe(spawnFailuresBefore + 1);
        expect(yield* daemonfrontFatalCount("spawn_failure")).toBe(fatalSpawnFailuresBefore + 1);
        yield* session.close;
      }).pipe(Effect.provide(layerService)),
    );
  },
);
