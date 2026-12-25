// @effect-diagnostics nodeBuiltinImport:off - the daemon-front proxy is inherently a Node stream adapter.
// @effect-diagnostics runEffectInsideEffect:off - the SDK spawn hook is synchronous; control effects cross one serialized promise bridge.
// @effect-diagnostics effectFnOpportunity:off - daemon fan-out callbacks correlate one wire frame before dispatching and are not reusable operations.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import * as NodeUtil from "node:util";

import type {
  SpawnOptions as ClaudeSpawnOptions,
  SpawnedProcess as ClaudeSpawnedProcess,
} from "@anthropic-ai/claude-agent-sdk";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as HostProcess from "@stego-dev/shared/HostProcess";

import * as Metrics from "../observability/Metrics.ts";
import * as PooldClient from "../pool/PooldClient.ts";
import { supportsProvcoreProcessPlane } from "./provcoreCapabilities.ts";

const STDOUT_HIGH_WATERMARK_BYTES = 64 * 1024;
const REDUCER_BATCH_BYTE_CAP = 256 * 1024;
const REDUCER_BATCH_EVENT_CAP = 256;
const REDUCER_FLUSH_INTERVAL_MS = 50;
// Initial output window in decoded wire bytes. 2 MiB is deliberately smaller than the
// worst observed burst (5.3 MiB) so credit replenishment is always exercised, large
// enough to keep several 256 KiB reducer batches in flight per session, and small
// enough to bound per-child queued memory even if the consumer stops entirely.
const OUTPUT_CREDIT_INITIAL_BYTES = 2 * 1024 * 1024;
// Defense-in-depth bound in wire-cost bytes (not batch count: credit bounds in-flight
// bytes strictly, but a trickling producer legitimately emits many small batches inside
// the byte window). Triple the credit window is unreachable with a conforming daemon;
// crossing it stays session-fatal because a dropped sequenced batch can never resume.
const OUTPUT_QUEUE_SANITY_BYTE_COST = 3 * OUTPUT_CREDIT_INITIAL_BYTES;

type OutputBatch = {
  readonly batchSeq: number;
  readonly events: ReadonlyArray<unknown>;
  /** Sum of wireBytes base64 payload lengths — the queue occupancy cost metric. */
  readonly byteCost: number;
};

/** Occupancy cost of one batch in base64 wire characters; consistent in/out so the
 * sanity accounting cannot drift even though it is not the decoded-byte exact count. */
const batchByteCost = (events: ReadonlyArray<unknown>): number => {
  let cost = 0;
  for (const event of events) {
    if (typeof event !== "object" || event === null) continue;
    if (Reflect.get(event, "kind") !== "wireBytes") continue;
    const bytesBase64 = Reflect.get(event, "bytesBase64");
    if (typeof bytesBase64 === "string") cost += bytesBase64.length;
  }
  return cost;
};

export interface ClaudeDaemonFrontSpawnedAck {
  readonly sessionId: string;
  readonly pid: number;
  readonly jobProtected: boolean;
}

export interface ClaudeDaemonFrontSpawnHooks {
  readonly onSpawned?: (ack: ClaudeDaemonFrontSpawnedAck) => void;
  /** Ordered lossless stderr bytes. Consumers that need text should use onStderrText. */
  readonly onStderrBytes?: (bytes: Buffer) => void;
  /** UTF-8 stderr text with byte-split sequences reassembled across wire chunks. */
  readonly onStderrText?: (text: string) => void;
  readonly onStderrClose?: () => void;
}

export interface ClaudeDaemonFrontSpawnedProcess extends ClaudeSpawnedProcess {
  readonly daemonSessionId: string;
  readonly pid: number | undefined;
  readonly jobProtected: boolean | undefined;
}

export interface ClaudeDaemonFrontProcessDiagnostics {
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly pid?: number;
  readonly jobProtected?: boolean;
  readonly stdinFramesSent: number;
  readonly stdinBytesSent: number;
  readonly stdinCloseSent: boolean;
  readonly outputBatchesObserved: number;
  readonly outputWireEventsObserved: number;
  readonly outputBytesWritten: number;
  readonly outputQueueSize: number;
  readonly outputQueueByteCost: number;
  readonly outputQueueCapacity: number;
  readonly outputOverflows: number;
  readonly stderrFramesObserved: number;
  readonly stderrBytesObserved: number;
  readonly stderrEnded: boolean;
  readonly reducerTerminated: boolean;
  readonly exitReceived: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  readonly finished: boolean;
  readonly failed: boolean;
  readonly failureReason?: string;
}

export interface ClaudeDaemonFrontSessionDiagnostics {
  readonly providerSessionId: string;
  readonly processes: ReadonlyArray<ClaudeDaemonFrontProcessDiagnostics>;
}

export interface ClaudeDaemonFrontSession {
  /**
   * SDK synchronous spawn hook. Undefined means the daemon path was invalidated before
   * this spawn and the caller must use its legacy local-spawn fallback for the new query.
   */
  readonly spawn: (
    spawnOptions: ClaudeSpawnOptions,
    hooks?: ClaudeDaemonFrontSpawnHooks,
  ) => ClaudeDaemonFrontSpawnedProcess | undefined;
  /** Terminate every daemon child owned by this query-local factory. */
  readonly close: Effect.Effect<void>;
  readonly diagnostics: Effect.Effect<ClaudeDaemonFrontSessionDiagnostics>;
}

export interface ClaudeDaemonFrontProcessService {
  readonly daemonPid: Effect.Effect<Option.Option<number>, never>;
  readonly openClaudeSession: (input: {
    readonly providerSessionId: string;
  }) => Effect.Effect<Option.Option<ClaudeDaemonFrontSession>>;
}

export class ClaudeDaemonFrontProcess extends Context.Service<
  ClaudeDaemonFrontProcess,
  ClaudeDaemonFrontProcessService
>()("stego/provider/ClaudeDaemonFrontProcess") {}

const daemonFrontError = (reason: string) =>
  new Error(`Provcore Claude daemon-front process failed: ${reason}`);

/** Daemon-front is the default Claude process plane. `off` and `legacy` are the
 * rollout escape hatches; `shadow` and `mirror` remain exclusive experimental modes. */
export const claudeDaemonFrontModeEnabled = (mode: string | undefined): boolean =>
  mode === undefined || mode === "daemon-front";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

type DaemonfrontFatalReason =
  | "daemon_death"
  | "protocol_error"
  | "spawn_failure"
  | "output_overflow"
  | "stdin_gap";

/** Collapse detailed invariant strings into the low-cardinality rollout label set. */
const fatalMetricReason = (reason: string): DaemonfrontFatalReason => {
  const lower = reason.toLowerCase();
  if (lower.startsWith("daemon-exited")) return "daemon_death";
  if (lower.startsWith("spawn failed")) return "spawn_failure";
  if (lower.includes("credit-window sanity bound")) return "output_overflow";
  if (lower.includes("stdin")) return "stdin_gap";
  return "protocol_error";
};

const updateDaemonfrontDuration = (elapsedMs: number) =>
  Metric.update(
    Metric.withAttributes(
      Metrics.provcoreDaemonfrontSessionDurationMs,
      Metrics.metricAttributes({ provider: "claude" }),
    ),
    Duration.millis(Math.max(0, elapsedMs)),
  );

const decodeBase64Fresh = (bytesBase64: string): Buffer => Buffer.from(bytesBase64, "base64");

interface SessionState {
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly process: DaemonFrontSpawnedProcess;
  readonly hooks: ClaudeDaemonFrontSpawnHooks;
  readonly stderrDecoder: NodeUtil.TextDecoder;
  queue: Queue.Queue<OutputBatch> | undefined;
  controlChain: Promise<void>;
  nextStdinSeq: number;
  stdinFramesSent: number;
  stdinBytesSent: number;
  stdinCloseSent: boolean;
  expectedBatchSeq: number;
  expectedStderrSeq: number;
  outputBatchesObserved: number;
  outputWireEventsObserved: number;
  outputBytesWritten: number;
  outputQueueByteCost: number;
  outputOverflows: number;
  stderrFramesObserved: number;
  stderrBytesObserved: number;
  stderrEnded: boolean;
  reducerTerminated: boolean;
  outputDrained: boolean;
  exitReceived: boolean;
  finished: boolean;
  terminating: boolean;
  failed: boolean;
  failureReason: string | undefined;
  readonly startedAtMs: number;
  terminalMetricsRecorded: boolean;
  daemonStats: PooldClient.ProvProcessStats | undefined;
  daemonStatsReported: boolean;
  evidenceLogged: boolean;
}

interface FactoryState {
  readonly providerSessionId: string;
  readonly processes: Set<SessionState>;
  closed: boolean;
}

interface DaemonFrontControl {
  readonly canWriteStdin: () => boolean;
  readonly writeStdin: (bytes: Buffer) => Promise<void>;
  readonly shouldCloseStdinOnDestroy: () => boolean;
  readonly closeStdin: () => Promise<void>;
  readonly canKill: () => boolean;
  readonly kill: (signal: NodeJS.Signals) => Promise<unknown>;
  readonly markFailed: (reason: string) => void;
}

const recordDaemonStats = (state: SessionState, stats: PooldClient.ProvProcessStats) =>
  Effect.suspend(() => {
    if (state.daemonStatsReported) return Effect.void;
    state.daemonStatsReported = true;
    state.daemonStats = stats;
    return Effect.andThen(
      Metrics.increment(
        Metrics.provcoreDaemonfrontBytesTotal,
        { provider: "claude", direction: "raw_in" },
        stats.reducerInputBytes,
      ),
      Effect.andThen(
        Metrics.increment(
          Metrics.provcoreDaemonfrontBytesTotal,
          { provider: "claude", direction: "reduced_out" },
          stats.reducerOutputBytes,
        ),
        Metrics.increment(
          Metrics.provcoreDaemonfrontCreditStallTotal,
          { provider: "claude" },
          stats.creditStallCount,
        ),
      ),
    );
  });

/** Terminal evidence is one structured log per process, carrying IDs in log fields (never metric labels). */
const logSessionEvidence = (
  state: SessionState,
  outcome: "exited" | "terminated" | "fatal",
  extra: Readonly<Record<string, unknown>> = {},
) =>
  Effect.suspend(() => {
    if (state.evidenceLogged) return Effect.void;
    state.evidenceLogged = true;
    return Effect.logInfo("Provcore Claude daemon-front session evidence", {
      outcome,
      providerSessionId: state.providerSessionId,
      daemonSessionId: state.daemonSessionId,
      pid: state.process.pid,
      exitCode: state.process.exitCode,
      signalCode: state.process.signalCode,
      stdinFramesSent: state.stdinFramesSent,
      stdinBytesSent: state.stdinBytesSent,
      outputBatchesObserved: state.outputBatchesObserved,
      outputBytesWritten: state.outputBytesWritten,
      outputOverflows: state.outputOverflows,
      stderrBytesObserved: state.stderrBytesObserved,
      reducerInputBytes: state.daemonStats?.reducerInputBytes,
      reducerOutputBytes: state.daemonStats?.reducerOutputBytes,
      creditStallCount: state.daemonStats?.creditStallCount,
      creditStallMs: state.daemonStats?.creditStallMs,
      failureReason: state.failureReason,
      ...extra,
    });
  });

const recordSessionTerminal = (
  state: SessionState,
  outcome: "exited" | "terminated" | "fatal",
  stats?: PooldClient.ProvProcessStats,
  extra: Readonly<Record<string, unknown>> = {},
) =>
  Effect.suspend(() => {
    const durationEffect = state.terminalMetricsRecorded
      ? Effect.void
      : Effect.andThen(
          Effect.sync(() => {
            state.terminalMetricsRecorded = true;
          }),
          updateDaemonfrontDuration(performance.now() - state.startedAtMs),
        );
    return Effect.andThen(
      stats === undefined ? Effect.void : recordDaemonStats(state, stats),
      Effect.andThen(durationEffect, logSessionEvidence(state, outcome, extra)),
    );
  });

class DaemonFrontSpawnedProcess implements ClaudeSpawnedProcess {
  readonly daemonSessionId: string;
  readonly stdin: NodeStream.Writable;
  readonly stdout: NodeStream.PassThrough;
  readonly events = new NodeEvents.EventEmitter();
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  jobProtectedValue: boolean | undefined;
  pidValue: number | undefined;
  private exitNotified = false;
  private pendingError: Error | undefined;
  private deliveringPendingError = false;
  private readonly control: DaemonFrontControl;

  constructor(daemonSessionId: string, control: DaemonFrontControl) {
    this.daemonSessionId = daemonSessionId;
    this.control = control;
    this.stdout = new NodeStream.PassThrough({ highWaterMark: STDOUT_HIGH_WATERMARK_BYTES });
    // A pre-readline destroy(error) must not become an uncaught stream exception. The
    // SDK still observes the same error through its stdout pipeline.
    this.stdout.on("error", () => {});
    this.stdin = new NodeStream.Writable({
      highWaterMark: STDOUT_HIGH_WATERMARK_BYTES,
      write: (chunk, _encoding, callback) => {
        if (!control.canWriteStdin()) {
          callback(new Error("daemon-front child stdin is closed"));
          return;
        }
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        control.writeStdin(bytes).then(
          () => callback(),
          (error) => {
            control.markFailed(`stdin control write failed: ${errorText(error)}`);
            callback(error instanceof Error ? error : new Error(String(error)));
          },
        );
      },
      final: (callback) => {
        control.closeStdin().then(
          () => callback(),
          (error) => {
            control.markFailed(`stdin close write failed: ${errorText(error)}`);
            callback(error instanceof Error ? error : new Error(String(error)));
          },
        );
      },
      destroy: (error, callback) => {
        if (control.shouldCloseStdinOnDestroy()) {
          void control.closeStdin().catch(() => {});
        }
        callback(error);
      },
    });
  }

  get pid(): number | undefined {
    return this.pidValue;
  }

  get jobProtected(): boolean | undefined {
    return this.jobProtectedValue;
  }

  kill(signal: NodeJS.Signals): boolean {
    if (!this.control.canKill()) return false;
    this.killed = true;
    void this.control.kill(signal).catch(() => {});
    return true;
  }

  noteSpawned(ack: ClaudeDaemonFrontSpawnedAck): void {
    this.pidValue = ack.pid;
    this.jobProtectedValue = ack.jobProtected;
  }

  noteExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitNotified) return;
    this.exitNotified = true;
    this.exitCode = code;
    this.signalCode = signal;
    if (!this.stdin.destroyed) this.stdin.destroy();
    queueMicrotask(() => this.events.emit("exit", code, signal));
  }

  /** `provTerminate` intentionally has no daemon exit frame; the host still owes
   * the SDK child-process contract an exit event for the child it asked the
   * daemon to kill. */
  noteTerminated(signal: NodeJS.Signals): void {
    this.killed = true;
    this.noteExit(null, signal);
  }

  /** A daemon-front fatal ends the process-plane session without a child exit
   * frame. Emit the unknown-status exit after the error so the SDK transport can
   * finish even when readline observes the stream error first. */
  noteFatalExit(): void {
    this.killed = true;
    this.noteExit(null, null);
  }

  fail(error: Error): void {
    if (!this.stdout.destroyed) this.stdout.destroy(error);
    if (!this.stdin.destroyed) this.stdin.destroy();
    this.pendingError ??= error;
    this.deliverPendingError();
    this.noteFatalExit();
  }

  private deliverPendingError(): void {
    if (this.pendingError === undefined || this.deliveringPendingError) return;
    if (this.events.listenerCount("error") === 0) return;
    const error = this.pendingError;
    this.pendingError = undefined;
    this.deliveringPendingError = true;
    queueMicrotask(() => {
      this.deliveringPendingError = false;
      this.events.emit("error", error);
    });
  }

  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  on(event: "exit" | "error", listener: (...args: Array<never>) => void): void {
    this.events.on(event, listener as (...args: Array<unknown>) => void);
    if (event === "error") this.deliverPendingError();
  }

  once(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: "error", listener: (error: Error) => void): void;
  once(event: "exit" | "error", listener: (...args: Array<never>) => void): void {
    this.events.once(event, listener as (...args: Array<unknown>) => void);
    if (event === "error") this.deliverPendingError();
  }

  off(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  off(event: "error", listener: (error: Error) => void): void;
  off(event: "exit" | "error", listener: (...args: Array<never>) => void): void {
    this.events.off(event, listener as (...args: Array<unknown>) => void);
  }

  asSpawnedProcess(): ClaudeDaemonFrontSpawnedProcess {
    return this as unknown as ClaudeDaemonFrontSpawnedProcess;
  }
}

const writeProxy = (state: SessionState, bytes: Buffer) =>
  Effect.callback<void>((resume) => {
    const stdout = state.process.stdout;
    if (stdout.destroyed || stdout.writableEnded) return resume(Effect.void);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      stdout.off("drain", finish).off("close", finish).off("error", finish);
      resume(Effect.void);
    };
    stdout.once("drain", finish).once("close", finish).once("error", finish);
    if (stdout.write(bytes)) finish();
  });

/** @public */
export const layer = Layer.effect(
  ClaudeDaemonFrontProcess,
  Effect.gen(function* () {
    // Default-on process plane. The gate still precedes the daemon client, so
    // explicit off/legacy/shadow/mirror modes never spawn the daemon from here.
    // `STEGO_PROVCORE_CLAUDE_MODE` is single-valued, so daemon-front cannot
    // combine with shadow or mirror; the adapter documents why that is wanted.
    const layerEnvironment = yield* HostProcess.Environment;
    if (!claudeDaemonFrontModeEnabled(layerEnvironment.STEGO_PROVCORE_CLAUDE_MODE)) {
      return ClaudeDaemonFrontProcess.of({
        daemonPid: Effect.succeedNone,
        openClaudeSession: Effect.fn("ClaudeDaemonFrontProcess.openClaudeSession.disabled")(
          () => Effect.succeedNone,
        ),
      });
    }

    const sessions = new Map<string, SessionState>();
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    let nextDaemonSession = 1;
    let daemonDegraded = false;
    let transportUsable = true;

    const enqueueControl = <A>(
      state: SessionState,
      effect: Effect.Effect<A, PooldClient.PooldClientError>,
    ): Promise<A> => {
      if (!transportUsable) {
        return Promise.reject(new Error("pool daemon transport is invalidated"));
      }
      const run = state.controlChain.then(() => runPromise(effect));
      state.controlChain = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    };

    function finishSessionIfReady(state: SessionState): Effect.Effect<void> {
      return Effect.suspend(() => {
        if (
          state.finished ||
          !state.exitReceived ||
          !state.stderrEnded ||
          !state.outputDrained ||
          state.failed ||
          state.terminating
        ) {
          return Effect.void;
        }
        state.finished = true;
        sessions.delete(state.daemonSessionId);
        return Effect.andThen(
          recordSessionTerminal(state, "exited"),
          state.queue === undefined ? Effect.void : Queue.shutdown(state.queue),
        );
      });
    }

    const failSession = Effect.fn("ClaudeDaemonFrontProcess.failSession")(function* (
      state: SessionState,
      reason: string,
    ) {
      if (state.failed || state.terminating) return;
      state.failed = true;
      state.failureReason = reason;
      sessions.delete(state.daemonSessionId);
      yield* Metrics.increment(Metrics.provcoreDaemonfrontFatalTotal, {
        provider: "claude",
        reason: fatalMetricReason(reason),
      });
      yield* Effect.logWarning("Provcore Claude daemon-front session failed; session is fatal", {
        providerSessionId: state.providerSessionId,
        daemonSessionId: state.daemonSessionId,
        reason,
      });
      yield* recordSessionTerminal(state, "fatal");
      if (state.queue !== undefined) yield* Queue.shutdown(state.queue);
      yield* Effect.sync(() => {
        if (transportUsable && !state.exitReceived) {
          void enqueueControl(
            state,
            poold.provKill({ sessionId: state.daemonSessionId, signal: "SIGKILL" }),
          ).catch(() => {});
        }
        state.process.fail(daemonFrontError(reason));
      });
    });

    const failSessionAsync = (state: SessionState, reason: string) => {
      runFork(failSession(state, reason));
    };

    const failAll = (reason: string) =>
      Effect.forEach([...sessions.values()], (state) => failSession(state, reason), {
        discard: true,
      });

    const processBatch = Effect.fnUntraced(function* (state: SessionState, batch: OutputBatch) {
      if (batch.batchSeq !== state.expectedBatchSeq) {
        return yield* failSession(
          state,
          `daemon batch sequence gap: expected ${state.expectedBatchSeq}, got ${batch.batchSeq}`,
        );
      }
      state.outputQueueByteCost = Math.max(0, state.outputQueueByteCost - batch.byteCost);
      state.expectedBatchSeq += 1;
      state.outputBatchesObserved += 1;
      // Decoded wire bytes written downstream by this batch. Credit is replenished
      // only after writeProxy backpressure clears, which is what makes the daemon's
      // output window track the real consumer speed end to end.
      let creditBytes = 0;
      for (const [eventIndex, event] of batch.events.entries()) {
        if (typeof event !== "object" || event === null) {
          return yield* failSession(
            state,
            `malformed daemon event at batch ${batch.batchSeq}.${eventIndex}`,
          );
        }
        const kind = Reflect.get(event, "kind");
        if (kind === "wireBytes") {
          const bytesBase64 = Reflect.get(event, "bytesBase64");
          if (typeof bytesBase64 !== "string") {
            return yield* failSession(
              state,
              `malformed wireBytes event at batch ${batch.batchSeq}.${eventIndex}`,
            );
          }
          // Base64 decoding allocates a fresh exact-size buffer here; no proxy byte
          // retains the parsed NDJSON frame or a shared transport backing slab.
          const bytes = decodeBase64Fresh(bytesBase64);
          state.outputWireEventsObserved += 1;
          state.outputBytesWritten += bytes.byteLength;
          yield* writeProxy(state, bytes);
          creditBytes += bytes.byteLength;
          continue;
        }
        if (kind === "terminated") {
          yield* replenishCredit(state, creditBytes);
          state.reducerTerminated = true;
          state.outputDrained = true;
          yield* Effect.sync(() => {
            if (!state.process.stdout.destroyed && !state.process.stdout.writableEnded) {
              state.process.stdout.end();
            }
          });
          yield* finishSessionIfReady(state);
          return;
        }
        return yield* failSession(
          state,
          `unknown daemon event kind ${String(kind)} at batch ${batch.batchSeq}.${eventIndex}`,
        );
      }
      yield* replenishCredit(state, creditBytes);
    });

    // Fire-and-forget credit grant. A failed send means the transport is broken,
    // which independently invalidates every session; a lost credit would only stall
    // output, never corrupt it, so this logs rather than failing the session.
    const replenishCredit = (state: SessionState, bytes: number) =>
      bytes === 0 || state.failed || state.terminating
        ? Effect.void
        : poold.provCredit({ sessionId: state.daemonSessionId, bytes }).pipe(
            Effect.catch((error) =>
              Effect.logWarning("daemon-front credit grant failed", {
                daemonSessionId: state.daemonSessionId,
                bytes,
                cause: error,
              }),
            ),
          );

    const outputWorker = (
      state: SessionState,
      queue: Queue.Queue<OutputBatch>,
    ): Effect.Effect<void> => {
      const loop: Effect.Effect<void, never> = Effect.suspend(() =>
        state.outputDrained || state.failed || state.terminating
          ? Effect.void
          : Queue.take(queue).pipe(
              Effect.flatMap((batch) => processBatch(state, batch)),
              Effect.andThen(loop),
            ),
      );
      return loop.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : state.failed || state.terminating || state.outputDrained
              ? Effect.void
              : failSession(state, `daemon-front output worker failure: ${cause.toString()}`),
        ),
      );
    };

    const handleStderr = Effect.fnUntraced(function* (
      state: SessionState,
      seq: number,
      bytesBase64: string,
    ) {
      if (seq !== state.expectedStderrSeq) {
        return yield* failSession(
          state,
          `daemon stderr sequence gap: expected ${state.expectedStderrSeq}, got ${seq}`,
        );
      }
      state.expectedStderrSeq += 1;
      const bytes = decodeBase64Fresh(bytesBase64);
      state.stderrFramesObserved += 1;
      state.stderrBytesObserved += bytes.byteLength;
      state.hooks.onStderrBytes?.(bytes);
      const text = state.stderrDecoder.decode(bytes, { stream: true });
      if (text.length > 0) state.hooks.onStderrText?.(text);
    });

    const handleStderrEof = Effect.fnUntraced(function* (state: SessionState) {
      if (state.stderrEnded) return;
      state.stderrEnded = true;
      const tail = state.stderrDecoder.decode();
      if (tail.length > 0) state.hooks.onStderrText?.(tail);
      state.hooks.onStderrClose?.();
      yield* finishSessionIfReady(state);
    });

    const handleExit = Effect.fnUntraced(function* (
      state: SessionState,
      exitCode: number | null,
      signalCode: string | null,
      stats: PooldClient.ProvProcessStats | undefined,
    ) {
      if (state.exitReceived) {
        return yield* failSession(state, "daemon emitted a duplicate process exit");
      }
      state.exitReceived = true;
      state.process.noteExit(exitCode, signalCode as NodeJS.Signals | null);
      if (stats !== undefined) yield* recordDaemonStats(state, stats);
      yield* finishSessionIfReady(state);
    });

    const poold = yield* PooldClient.make({
      onProvEvents: (sessionId, batchSeq, events) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminating) return Effect.void;
        if (state.queue === undefined) {
          return failSession(state, "daemon output arrived before output pump initialization");
        }
        const byteCost = batchByteCost(events);
        if (state.outputQueueByteCost + byteCost > OUTPUT_QUEUE_SANITY_BYTE_COST) {
          state.outputOverflows += 1;
          return failSession(
            state,
            "daemon output exceeded the credit-window sanity bound (non-conforming daemon?)",
          );
        }
        state.outputQueueByteCost += byteCost;
        Queue.offerUnsafe(state.queue, { batchSeq, events, byteCost });
        return Effect.void;
      },
      onProvStderr: (sessionId, seq, bytesBase64) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminating) return Effect.void;
        return handleStderr(state, seq, bytesBase64);
      },
      onProvStderrEof: (sessionId) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminating) return Effect.void;
        return handleStderrEof(state);
      },
      onProvExit: (sessionId, exitCode, signalCode, stats) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminating) return Effect.void;
        return handleExit(state, exitCode, signalCode, stats);
      },
      onProvFatal: (sessionId, reason) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminating) return Effect.void;
        return failSession(state, `daemon session fatal: ${reason}`);
      },
      onUncorrelatedError: (message) => {
        daemonDegraded = true;
        return failAll(`daemon-protocol-error: ${message}`);
      },
      onSessionInvalidated: (error) => {
        daemonDegraded = true;
        transportUsable = false;
        return failAll(`daemon-exited: ${error.message}`);
      },
    });

    const initializeState = (state: SessionState): Promise<void> =>
      runPromise(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<OutputBatch>();
          state.queue = queue;
          yield* outputWorker(state, queue).pipe(Effect.forkDetach);
        }),
      );

    // Daemon capabilities are transport-static. Cache both yes and no answers:
    // a missing/old daemon must fall back once, not pay a spawn/handshake failure
    // in the first turn of every query.
    const processPlaneAvailable = yield* Effect.cached(
      poold.capabilities.pipe(
        // `prov-process-stats` is part of the rollout gate: an older daemon can
        // run the process plane but cannot supply the byte/credit evidence this
        // rollout is meant to measure, so it falls back instead of flying blind.
        Effect.map((capabilities) =>
          supportsProvcoreProcessPlane(capabilities, "claude-stream-json"),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Provcore Claude daemon-front process plane unavailable", {
            cause: error,
          }).pipe(Effect.as(false)),
        ),
      ),
    );

    const openClaudeSession = Effect.fn("ClaudeDaemonFrontProcess.openClaudeSession")(
      function* (input: { readonly providerSessionId: string }) {
        if (daemonDegraded) return Option.none<ClaudeDaemonFrontSession>();
        if (!(yield* processPlaneAvailable)) return Option.none<ClaudeDaemonFrontSession>();

        const factory: FactoryState = {
          providerSessionId: input.providerSessionId,
          processes: new Set(),
          closed: false,
        };

        const spawn = (
          spawnOptions: ClaudeSpawnOptions,
          hooks: ClaudeDaemonFrontSpawnHooks = {},
        ): ClaudeDaemonFrontSpawnedProcess | undefined => {
          if (factory.closed || daemonDegraded) return undefined;
          const daemonSessionId = `claude-daemon-front-${input.providerSessionId}-${nextDaemonSession++}`;
          let state!: SessionState;
          const control: DaemonFrontControl = {
            canWriteStdin: () =>
              transportUsable &&
              !state.failed &&
              !state.terminating &&
              !state.exitReceived &&
              !state.stdinCloseSent,
            writeStdin: (bytes) => {
              if (!control.canWriteStdin()) {
                return Promise.reject(new Error("daemon-front child stdin is closed"));
              }
              const seq = state.nextStdinSeq++;
              const bytesBase64 = bytes.toString("base64");
              return enqueueControl(
                state,
                poold.provStdin({ sessionId: daemonSessionId, seq, bytesBase64 }),
              ).then(() => {
                state.stdinFramesSent += 1;
                state.stdinBytesSent += bytes.byteLength;
              });
            },
            shouldCloseStdinOnDestroy: () =>
              transportUsable &&
              !state.stdinCloseSent &&
              !state.failed &&
              !state.terminating &&
              !state.exitReceived,
            closeStdin: () => {
              if (state.stdinCloseSent) return Promise.resolve();
              state.stdinCloseSent = true;
              if (!transportUsable) {
                return Promise.reject(new Error("pool daemon transport is invalidated"));
              }
              return enqueueControl(state, poold.provStdinClose(daemonSessionId)).then(
                () => undefined,
              );
            },
            canKill: () =>
              transportUsable && !state.failed && !state.terminating && !state.exitReceived,
            kill: (signal) =>
              enqueueControl(state, poold.provKill({ sessionId: daemonSessionId, signal })),
            markFailed: (reason) => {
              failSessionAsync(state, reason);
            },
          };
          const processProxy = new DaemonFrontSpawnedProcess(daemonSessionId, control);
          state = {
            providerSessionId: input.providerSessionId,
            daemonSessionId,
            process: processProxy,
            hooks,
            stderrDecoder: new NodeUtil.TextDecoder("utf-8"),
            queue: undefined,
            controlChain: Promise.resolve(),
            nextStdinSeq: 0,
            stdinFramesSent: 0,
            stdinBytesSent: 0,
            stdinCloseSent: false,
            expectedBatchSeq: 1,
            expectedStderrSeq: 1,
            outputBatchesObserved: 0,
            outputWireEventsObserved: 0,
            outputBytesWritten: 0,
            outputQueueByteCost: 0,
            outputOverflows: 0,
            stderrFramesObserved: 0,
            stderrBytesObserved: 0,
            stderrEnded: false,
            reducerTerminated: false,
            outputDrained: false,
            exitReceived: false,
            finished: false,
            terminating: false,
            failed: false,
            failureReason: undefined,
            startedAtMs: performance.now(),
            terminalMetricsRecorded: false,
            daemonStats: undefined,
            daemonStatsReported: false,
            evidenceLogged: false,
          };
          state.controlChain = initializeState(state);
          state.controlChain.catch((error) => {
            failSessionAsync(state, `output pump initialization failed: ${errorText(error)}`);
          });
          sessions.set(daemonSessionId, state);
          factory.processes.add(state);

          const spawnEffect = poold.provSpawn({
            sessionId: daemonSessionId,
            argv: [spawnOptions.command, ...spawnOptions.args],
            mode: "reducer",
            ...(spawnOptions.cwd === undefined ? {} : { cwd: spawnOptions.cwd }),
            env: spawnOptions.env,
            config: {
              flushIntervalMs: REDUCER_FLUSH_INTERVAL_MS,
              batchByteCap: REDUCER_BATCH_BYTE_CAP,
              batchEventCap: REDUCER_BATCH_EVENT_CAP,
            },
            initialOutputCreditBytes: OUTPUT_CREDIT_INITIAL_BYTES,
          });
          void enqueueControl(state, spawnEffect).then(
            (ack) => {
              runFork(
                Effect.andThen(
                  Metrics.increment(Metrics.provcoreDaemonfrontSessionsTotal, {
                    provider: "claude",
                    outcome: "opened",
                  }),
                  Effect.logInfo("Provcore Claude daemon-front process opened", {
                    providerSessionId: state.providerSessionId,
                    daemonSessionId,
                    pid: ack.pid,
                    jobProtected: ack.jobProtected,
                  }),
                ),
              );
              if (state.failed || state.terminating) return;
              processProxy.noteSpawned(ack);
              hooks.onSpawned?.(ack);
            },
            (error) => {
              runFork(
                Metrics.increment(Metrics.provcoreDaemonfrontSessionsTotal, {
                  provider: "claude",
                  outcome: "spawn_failed",
                }),
              );
              failSessionAsync(state, `spawn failed: ${errorText(error)}`);
            },
          );

          const abort = spawnOptions.signal;
          if (abort !== undefined) {
            const onAbort = () => {
              processProxy.kill("SIGTERM");
            };
            if (abort.aborted) queueMicrotask(onAbort);
            else abort.addEventListener("abort", onAbort, { once: true });
            processProxy.events.once("exit", () => abort.removeEventListener("abort", onAbort));
          }

          return processProxy.asSpawnedProcess();
        };

        const close = Effect.gen(function* () {
          if (factory.closed) return;
          factory.closed = true;
          yield* Effect.forEach(
            [...factory.processes],
            (state) =>
              Effect.gen(function* () {
                if (state.finished) return;
                state.terminating = true;
                sessions.delete(state.daemonSessionId);
                yield* Effect.sync(() => {
                  if (!state.process.stdin.destroyed) state.process.stdin.destroy();
                  // EOF, not close-without-error: readline's async iterator never finishes when
                  // a clean destroy is the only signal, which pins the SDK readMessages generator.
                  if (!state.process.stdout.destroyed) {
                    state.process.stdout.push(null);
                    if (!state.process.stdout.writableEnded) state.process.stdout.end();
                  }
                });
                let terminateStats: PooldClient.ProvProcessStats | undefined;
                // Correlated teardown suppresses the daemon's exit frame by design, but the
                // SDK transport waits for the child-process `exit` event after stdout EOF.
                // Synthesize the teardown exit in every outcome (including interruption or a
                // lost terminate reply) so that wait cannot pin the final readMessages frame.
                const noteTerminated = Effect.sync(() => {
                  if (!state.exitReceived) state.process.noteTerminated("SIGKILL");
                });
                if (transportUsable) {
                  terminateStats = yield* Effect.promise(() =>
                    enqueueControl(state, poold.provTerminate(state.daemonSessionId)).then(
                      (stats) => stats,
                      () => undefined,
                    ),
                  ).pipe(Effect.ensuring(noteTerminated));
                } else {
                  yield* noteTerminated;
                }
                yield* recordSessionTerminal(state, "terminated", terminateStats);
                if (state.queue !== undefined) yield* Queue.shutdown(state.queue);
                state.finished = true;
              }),
            { discard: true, concurrency: 1 },
          );
        });

        const diagnostics = Effect.suspend(() =>
          Effect.forEach(
            [...factory.processes],
            (state) =>
              (state.queue === undefined
                ? Effect.succeed(0)
                : Queue.size(state.queue).pipe(Effect.orElseSucceed(() => 0))
              ).pipe(
                Effect.map((outputQueueSize): ClaudeDaemonFrontProcessDiagnostics => {
                  const base = {
                    providerSessionId: state.providerSessionId,
                    daemonSessionId: state.daemonSessionId,
                    ...(state.process.pid === undefined ? {} : { pid: state.process.pid }),
                    ...(state.process.jobProtected === undefined
                      ? {}
                      : { jobProtected: state.process.jobProtected }),
                    stdinFramesSent: state.stdinFramesSent,
                    stdinBytesSent: state.stdinBytesSent,
                    stdinCloseSent: state.stdinCloseSent,
                    outputBatchesObserved: state.outputBatchesObserved,
                    outputWireEventsObserved: state.outputWireEventsObserved,
                    outputBytesWritten: state.outputBytesWritten,
                    outputQueueSize,
                    outputQueueByteCost: state.outputQueueByteCost,
                    outputQueueCapacity: OUTPUT_QUEUE_SANITY_BYTE_COST,
                    outputOverflows: state.outputOverflows,
                    stderrFramesObserved: state.stderrFramesObserved,
                    stderrBytesObserved: state.stderrBytesObserved,
                    stderrEnded: state.stderrEnded,
                    reducerTerminated: state.reducerTerminated,
                    exitReceived: state.exitReceived,
                    exitCode: state.process.exitCode,
                    signalCode: state.process.signalCode,
                    finished: state.finished,
                    failed: state.failed,
                  };
                  return state.failureReason === undefined
                    ? base
                    : { ...base, failureReason: state.failureReason };
                }),
              ),
            { concurrency: 1 },
          ).pipe(
            Effect.map((processes): ClaudeDaemonFrontSessionDiagnostics => ({
              providerSessionId: input.providerSessionId,
              processes,
            })),
          ),
        );

        return Option.some<ClaudeDaemonFrontSession>({ spawn, close, diagnostics });
      },
    );

    return ClaudeDaemonFrontProcess.of({ daemonPid: poold.daemonPid, openClaudeSession });
  }),
);
