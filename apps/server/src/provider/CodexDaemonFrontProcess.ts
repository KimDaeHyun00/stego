// @effect-diagnostics nodeBuiltinImport:off effectFnOpportunity:off - byte-cost accounting and stderr decoding are process-plane adapters.
import * as NodeUtil from "node:util";

import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import type * as CodexClient from "effect-codex-app-server/client";
import * as CodexErrors from "effect-codex-app-server/errors";
import { appendStderrTail, stderrExcerpt } from "effect-codex-app-server/stderr";
import * as HostProcess from "@stego-dev/shared/HostProcess";

import * as PooldClient from "../pool/PooldClient.ts";
import * as Metrics from "../observability/Metrics.ts";

const OUTPUT_CREDIT_INITIAL_BYTES = 2 * 1024 * 1024;
const TEXT_STREAMS = new Set(["agent", "plan", "reasoningSummary", "reasoningContent"]);

/** Daemon-front is the default codex process plane. `off` and `legacy` are the
 * rollout escape hatches; `shadow` and `mirror` remain exclusive experimental modes. */
export const codexDaemonFrontModeEnabled = (mode: string | undefined): boolean =>
  mode === undefined || mode === "daemon-front";

const shouldCaptureRawProtocolLines = (
  environment: Readonly<Record<string, string | undefined>>,
): boolean => {
  const flag = environment.STEGO_PROVCORE_CAPTURE_RAW_LINES ?? environment.STEGO_PROVCORE_RAW_LOG;
  return flag === "1" || flag === "true";
};

const jsonStringByteLength = (text: string): number => {
  let bytes = 2;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      if (
        code === 0x22 ||
        code === 0x5c ||
        code === 0x08 ||
        code === 0x0c ||
        code === 0x0a ||
        code === 0x0d ||
        code === 0x09
      ) {
        bytes += 2;
      } else if (code < 0x20) {
        bytes += 6;
      } else {
        bytes += 1;
      }
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
};

const estimateJsonByteLength = (value: unknown, depth = 0): number => {
  if (value === null) return 4;
  switch (typeof value) {
    case "string":
      return jsonStringByteLength(value);
    case "number": {
      if (!Number.isFinite(value)) return 4;
      if (value === 0) return Object.is(value, -0) ? 2 : 1;
      if (Number.isInteger(value) && value > 0 && value < 1_000_000_000) {
        if (value < 10) return 1;
        if (value < 100) return 2;
        if (value < 1_000) return 3;
        if (value < 10_000) return 4;
        if (value < 100_000) return 5;
        if (value < 1_000_000) return 6;
        if (value < 10_000_000) return 7;
        if (value < 100_000_000) return 8;
        return 9;
      }
      return String(value).length;
    }
    case "boolean":
      return value ? 4 : 5;
    case "object": {
      if (depth > 64) return 2;
      if (Array.isArray(value)) {
        let bytes = 2;
        for (let index = 0; index < value.length; index += 1) {
          if (index > 0) bytes += 1;
          const entry = value[index];
          bytes +=
            entry === undefined || typeof entry === "function" || typeof entry === "symbol"
              ? 4
              : estimateJsonByteLength(entry, depth + 1);
        }
        return bytes;
      }
      const record = value as Record<string, unknown>;
      let bytes = 2;
      let first = true;
      for (const key in record) {
        if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
        const entry = record[key];
        if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") {
          continue;
        }
        if (!first) bytes += 1;
        first = false;
        bytes += jsonStringByteLength(key) + 1 + estimateJsonByteLength(entry, depth + 1);
      }
      return bytes;
    }
    default:
      return 0;
  }
};

type TextIncrementHandler =
  NonNullable<CodexClient.CodexAppServerClient["Service"]["provcoreMirror"]> extends infer Mirror
    ? Mirror extends {
        readonly handleTextIncrement: (
          handler: (event: infer Event) => Effect.Effect<void, never>,
        ) => Effect.Effect<void>;
      }
      ? (event: Event) => Effect.Effect<void, never>
      : never
    : never;

type OutputIncrementHandler = (event: {
  readonly turnId: string;
  readonly itemId: string;
  readonly text: string;
}) => Effect.Effect<void, never>;

interface BatchMessage {
  readonly batchSeq: number;
  readonly events: ReadonlyArray<unknown>;
  readonly rawLine: string;
}

interface SessionState {
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly queue: Queue.Queue<BatchMessage>;
  readonly stderrDecoder: NodeUtil.TextDecoder;
  textHandler: TextIncrementHandler | undefined;
  outputHandler: OutputIncrementHandler | undefined;
  ingress: CodexClient.CodexAppServerClient["Service"]["externalIngress"] | undefined;
  expectedBatchSeq: number;
  expectedStderrSeq: number;
  nextStdinSeq: number;
  readonly textSeqs: Map<string, number>;
  pid: number | undefined;
  stderrTail: string;
  stderrEnded: boolean;
  exitCode: number | null;
  signalCode: string | null;
  readonly exitDeferred: Deferred.Deferred<void>;
  readonly stderrEofDeferred: Deferred.Deferred<void>;
  outputDrained: boolean;
  exitReceived: boolean;
  terminated: boolean;
  terminating: boolean;
  failed: boolean;
  failureReason: string | undefined;
  outputQueueByteCost: number;
  readonly startedAtMs: number;
  daemonStats: PooldClient.ProvProcessStats | undefined;
  daemonStatsReported: boolean;
  terminalMetricsRecorded: boolean;
  evidenceLogged: boolean;
  finished: boolean;
  stdinFramesSent: number;
  stdinBytesSent: number;
  outputBatchesObserved: number;
  outputEventsObserved: number;
  outputBytesWritten: number;
  stderrFramesObserved: number;
  stderrBytesObserved: number;
}

export interface CodexDaemonFrontSession {
  readonly daemonSessionId: string;
  readonly pid: number;
  readonly stdio: Stdio.Stdio;
  /** Legacy child-process parity: exit status and stderr excerpt behind stream-end termination. */
  readonly terminationError: Effect.Effect<CodexErrors.CodexAppServerError, never>;
  readonly mirror: NonNullable<CodexClient.CodexAppServerClient["Service"]["provcoreMirror"]>;
  readonly attach: (
    client: CodexClient.CodexAppServerClient["Service"],
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly close: Effect.Effect<void>;
}

export interface CodexDaemonFrontOpenInput {
  readonly providerSessionId: string;
  readonly argv: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly shell?: boolean;
}

export interface CodexDaemonFrontProcessService {
  readonly modeEnabled: boolean;
  readonly daemonPid: Effect.Effect<Option.Option<number>, never>;
  readonly provStats: PooldClient.PooldClientService["provStats"];
  readonly openCodexSession: (
    input: CodexDaemonFrontOpenInput,
  ) => Effect.Effect<
    Option.Option<CodexDaemonFrontSession>,
    PooldClient.PooldClientError,
    Scope.Scope
  >;
}

export class CodexDaemonFrontProcess extends Context.Service<
  CodexDaemonFrontProcess,
  CodexDaemonFrontProcessService
>()("stego/provider/CodexDaemonFrontProcess") {}

const byteLength = (text: string) => Buffer.byteLength(text, "utf8");

type DaemonfrontFatalReason =
  | "missing_frame"
  | "oversized_frame"
  | "sequence_gap"
  | "credit_window_exceeded"
  | "daemon_death"
  | "spawn_failure"
  | "ingress_before_attach"
  | "duplicate_exit"
  | "other";

const fatalMetricReason = (reason: string): DaemonfrontFatalReason => {
  if (reason.includes("sequence gap") || reason.includes("splice count mismatch")) {
    return "sequence_gap";
  }
  if (reason.includes("credit-window")) return "credit_window_exceeded";
  if (reason.includes("daemon-exited") || reason.includes("daemon session fatal")) {
    return "daemon_death";
  }
  if (reason.includes("before client attachment")) return "ingress_before_attach";
  if (reason.includes("duplicate process exit")) return "duplicate_exit";
  return "other";
};

const updateDaemonfrontDuration = (elapsedMs: number) =>
  Metric.update(
    Metric.withAttributes(
      Metrics.provcoreDaemonfrontSessionDurationMs,
      Metrics.metricAttributes({ provider: "codex" }),
    ),
    Duration.millis(Math.max(0, elapsedMs)),
  );

const recordSessionTerminal = (
  state: {
    readonly startedAtMs: number;
    daemonStats: PooldClient.ProvProcessStats | undefined;
    terminalMetricsRecorded: boolean;
  },
  _outcome: "exited" | "terminated" | "fatal",
): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (state.terminalMetricsRecorded) return Effect.void;
    state.terminalMetricsRecorded = true;
    const duration = updateDaemonfrontDuration(performance.now() - state.startedAtMs);
    const stats = state.daemonStats;
    if (stats === undefined) return duration;
    return Effect.andThen(
      duration,
      Effect.andThen(
        Metrics.increment(
          Metrics.provcoreDaemonfrontBytesTotal,
          { provider: "codex", direction: "raw_in" },
          stats.reducerInputBytes,
        ),
        Effect.andThen(
          Metrics.increment(
            Metrics.provcoreDaemonfrontBytesTotal,
            { provider: "codex", direction: "reduced_out" },
            stats.reducerOutputBytes,
          ),
          Metrics.increment(
            Metrics.provcoreDaemonfrontCreditStallTotal,
            { provider: "codex" },
            stats.creditStallCount,
          ),
        ),
      ),
    );
  });

const logSessionEvidence = (
  state: SessionState,
  outcome: "exited" | "terminated" | "fatal",
): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (state.evidenceLogged) return Effect.void;
    state.evidenceLogged = true;
    return Effect.logInfo("Provcore codex daemon-front session evidence", {
      providerSessionId: state.providerSessionId,
      daemonSessionId: state.daemonSessionId,
      outcome,
      durationMs: Math.max(0, performance.now() - state.startedAtMs),
      pid: state.pid,
      stdinFramesSent: state.stdinFramesSent,
      stdinBytesSent: state.stdinBytesSent,
      outputBatchesObserved: state.outputBatchesObserved,
      outputEventsObserved: state.outputEventsObserved,
      outputBytesWritten: state.outputBytesWritten,
      stderrFramesObserved: state.stderrFramesObserved,
      stderrBytesObserved: state.stderrBytesObserved,
      reducerInputBytes: state.daemonStats?.reducerInputBytes ?? 0,
      reducerOutputBytes: state.daemonStats?.reducerOutputBytes ?? 0,
      creditStallCount: state.daemonStats?.creditStallCount ?? 0,
      creditStallMs: state.daemonStats?.creditStallMs ?? 0,
      failureReason: state.failureReason,
    });
  });

const recordDaemonStats = (
  state: SessionState,
  stats: PooldClient.ProvProcessStats,
): Effect.Effect<void> =>
  Effect.sync(() => {
    state.daemonStats = stats;
    state.daemonStatsReported = true;
  }).pipe(
    Effect.andThen(
      Effect.logInfo("Provcore codex daemon-front process evidence", {
        providerSessionId: state.providerSessionId,
        daemonSessionId: state.daemonSessionId,
        reducerInputBytes: stats.reducerInputBytes,
        reducerOutputBytes: stats.reducerOutputBytes,
        creditStallCount: stats.creditStallCount,
        creditStallMs: stats.creditStallMs,
        creditStalled: stats.creditStalled,
      }),
    ),
  );

// Raw passthrough frames are verbatim JSON splices inside the daemon batch line.
const extractRawSplices = (line: string): Array<string> => {
  const splices: Array<string> = [];
  let searchFrom = 0;
  for (;;) {
    const kindIndex = line.indexOf('"kind":"raw"', searchFrom);
    if (kindIndex === -1) return splices;
    const jsonKey = line.indexOf('"json":', kindIndex);
    if (jsonKey === -1) return splices;
    let index = jsonKey + '"json":'.length;
    while (line[index] === " ") index += 1;
    const start = index;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (; index < line.length; index += 1) {
      const char = line[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") {
        depth -= 1;
        if (depth === 0) {
          splices.push(line.slice(start, index + 1));
          searchFrom = index + 1;
          break;
        }
      }
    }
    if (index >= line.length) return splices;
  }
};

const parseJsonUnsafe = (line: string) => {
  try {
    return { ok: true as const, value: JSON.parse(line) as unknown };
  } catch {
    return { ok: false as const };
  }
};

const transportError = (reason: string) =>
  new CodexErrors.CodexAppServerTransportError({
    operation: "read-input-stream",
    cause: new Error(`Provcore codex daemon-front ingestion failed: ${reason}`),
  });

const translatedTermination = (error: unknown): CodexErrors.CodexAppServerError => {
  const record = typeof error === "object" && error !== null ? error : {};
  const tag = Reflect.get(record, "tag");
  const operation = Reflect.get(record, "operation");
  const method = Reflect.get(record, "method");
  const requestId = Reflect.get(record, "requestId");
  const payloadKind = Reflect.get(record, "payloadKind");
  const presentFields = Reflect.get(record, "presentFields");
  if (tag === "inputStreamEnded") return new CodexErrors.CodexAppServerInputStreamEndedError({});
  if (tag === "transportError") return transportError("daemon reducer transport error");
  return new CodexErrors.CodexAppServerProtocolParseError({
    operation: operation === "decode-wire-message" ? "decode-wire-message" : "route-wire-message",
    ...(typeof method === "string" ? { method } : {}),
    ...(typeof requestId === "string" ? { requestId } : {}),
    ...(typeof payloadKind === "string" ? { payloadKind: payloadKind as never } : {}),
    ...(Array.isArray(presentFields) ? { presentFields: presentFields as never } : {}),
  });
};

/** @public */
export const layer = Layer.effect(
  CodexDaemonFrontProcess,
  Effect.gen(function* () {
    const environment = yield* HostProcess.Environment;
    if (!codexDaemonFrontModeEnabled(environment.STEGO_PROVCORE_MODE)) {
      return CodexDaemonFrontProcess.of({
        modeEnabled: false,
        daemonPid: Effect.succeedNone,
        provStats: () =>
          Effect.succeed({
            aggregate: {
              sessionsSpawned: 0,
              sessionsSpawnFailed: 0,
              sessionsCompleted: 0,
              sessionsTerminated: 0,
              sessionsKillRequested: 0,
              sessionsActive: 0,
              reducerInputBytes: 0,
              reducerOutputBytes: 0,
              creditStallCount: 0,
              creditStallMs: 0,
            },
            sessions: [],
          }),
        openCodexSession: Effect.fn("CodexDaemonFrontProcess.openCodexSession.disabled")(
          () => Effect.succeedNone,
        ),
      });
    }

    const captureRawLines = shouldCaptureRawProtocolLines(environment);
    const sessions = new Map<string, SessionState>();
    let nextDaemonSession = 1;
    let daemonDegraded = false;
    let transportUsable = true;

    const failSession: (state: SessionState, reason: string) => Effect.Effect<void, never> =
      Effect.fnUntraced(function* (state: SessionState, reason: string) {
        if (state.failed || state.terminating) return;
        state.failed = true;
        state.failureReason = reason;
        sessions.delete(state.daemonSessionId);
        yield* Metrics.increment(Metrics.provcoreDaemonfrontFatalTotal, {
          provider: "codex",
          reason: fatalMetricReason(reason),
        });
        yield* recordSessionTerminal(state, "fatal");
        yield* Effect.logWarning("Provcore codex daemon-front session failed; session is fatal", {
          providerSessionId: state.providerSessionId,
          daemonSessionId: state.daemonSessionId,
          reason,
        });
        yield* Queue.shutdown(state.queue);
        if (transportUsable && !state.exitReceived) {
          yield* poold
            .provKill({ sessionId: state.daemonSessionId, signal: "SIGKILL" })
            .pipe(Effect.ignore);
        }
        if (state.ingress !== undefined) yield* state.ingress.terminate(transportError(reason));
        yield* logSessionEvidence(state, "fatal");
      });
    const failAll = (reason: string): Effect.Effect<void, never> =>
      Effect.forEach([...sessions.values()], (state) => failSession(state, reason), {
        discard: true,
      });
    const replenishCredit = (state: SessionState, bytes: number) =>
      bytes === 0 || state.failed || state.terminating
        ? Effect.void
        : poold
            .provCredit({ sessionId: state.daemonSessionId, bytes })
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("codex daemon-front credit grant failed", { cause: error }),
              ),
            );

    const finishSessionIfReady = (state: SessionState): Effect.Effect<void> =>
      Effect.suspend(() => {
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
          Effect.andThen(logSessionEvidence(state, "exited"), Queue.shutdown(state.queue)),
        );
      });

    const processEvent = Effect.fnUntraced(function* (
      state: SessionState,
      batch: BatchMessage,
      event: unknown,
      eventIndex: number,
      rawSplices: ReadonlyArray<string> | undefined,
      rawCursor: { value: number },
    ) {
      const malformed = (detail: string) =>
        failSession(state, `${detail} at batch ${batch.batchSeq}.${eventIndex}`);
      if (typeof event !== "object" || event === null)
        return yield* malformed("malformed daemon event");
      const kind = Reflect.get(event, "kind");
      if (kind === "raw") {
        if (rawSplices !== undefined) {
          const splice = rawSplices[rawCursor.value++];
          if (splice === undefined) return yield* malformed("missing raw splice");
          const parsed = parseJsonUnsafe(splice);
          if (!parsed.ok) return yield* malformed("unparseable raw splice");
          if (state.ingress === undefined)
            return yield* failSession(state, "daemon output arrived before client attachment");
          yield* state.ingress.inject(parsed.value, splice);
          return byteLength(splice);
        }
        if (!("json" in event)) return yield* malformed("missing raw json payload");
        const payload = Reflect.get(event, "json");
        if (payload === undefined) return yield* malformed("missing raw json payload");
        if (state.ingress === undefined)
          return yield* failSession(state, "daemon output arrived before client attachment");
        yield* state.ingress.inject(payload);
        return estimateJsonByteLength(payload);
      }
      if (kind === "textInc") {
        const stream = Reflect.get(event, "stream");
        const turnId = Reflect.get(event, "turnId");
        const itemId = Reflect.get(event, "itemId");
        const index = Reflect.get(event, "index");
        const text = Reflect.get(event, "text");
        const seq = Reflect.get(event, "seq");
        if (
          typeof stream !== "string" ||
          !TEXT_STREAMS.has(stream) ||
          typeof turnId !== "string" ||
          typeof itemId !== "string" ||
          typeof text !== "string" ||
          typeof seq !== "number" ||
          !Number.isSafeInteger(seq) ||
          seq < 1 ||
          (index !== undefined && typeof index !== "number")
        )
          return yield* malformed("malformed text increment");
        const key = `${stream}\u0000${turnId}\u0000${itemId}\u0000${index ?? ""}`;
        const expected = (state.textSeqs.get(key) ?? 0) + 1;
        if (seq !== expected)
          return yield* failSession(
            state,
            `text increment sequence gap for ${key}: expected ${expected}, got ${seq}`,
          );
        state.textSeqs.set(key, seq);
        if (state.textHandler !== undefined) {
          yield* state.textHandler({
            stream: stream as "agent" | "plan" | "reasoningSummary" | "reasoningContent",
            turnId,
            itemId,
            ...(typeof index === "number" ? { index } : {}),
            text,
            seq,
          });
        }
        return byteLength(text);
      }
      if (kind === "outInc") {
        const turnId = Reflect.get(event, "turnId");
        const itemId = Reflect.get(event, "itemId");
        const text = Reflect.get(event, "text");
        if (typeof turnId !== "string" || typeof itemId !== "string" || typeof text !== "string") {
          return yield* malformed("malformed output increment");
        }
        if (state.outputHandler !== undefined) yield* state.outputHandler({ turnId, itemId, text });
        return byteLength(text);
      }
      if (kind === "terminated") {
        state.terminated = true;
        state.outputDrained = true;
        if (state.ingress !== undefined) {
          // Legacy parity: the child-process client waits up to 250ms for stderr
          // to drain before finalizing termination, so the excerpt is complete.
          yield* Deferred.await(state.stderrEofDeferred).pipe(
            Effect.timeout("250 millis"),
            Effect.ignore,
          );
          const error = Reflect.get(event, "error");
          const tag =
            typeof error === "object" && error !== null ? Reflect.get(error, "tag") : undefined;
          // inputStreamEnded is the bare EOF fallback in the legacy protocol: the
          // exit-status path substitutes a ProcessExitedError when the child is
          // already reaped, so it must flow through terminate() unsubstituted.
          yield* tag === "inputStreamEnded"
            ? state.ingress.terminate()
            : state.ingress.terminate(translatedTermination(error));
        }
        yield* finishSessionIfReady(state);
        return 0;
      }
      return yield* malformed("unknown daemon event kind");
    });

    const processBatch = Effect.fnUntraced(function* (state: SessionState, batch: BatchMessage) {
      if (batch.batchSeq !== state.expectedBatchSeq) {
        return yield* failSession(
          state,
          `daemon batch sequence gap: expected ${state.expectedBatchSeq}, got ${batch.batchSeq}`,
        );
      }
      state.expectedBatchSeq += 1;
      state.outputBatchesObserved += 1;
      const rawSplices = captureRawLines ? extractRawSplices(batch.rawLine) : undefined;
      const rawCursor = { value: 0 };
      let creditBytes = 0;
      for (const [eventIndex, event] of batch.events.entries()) {
        const cost = yield* processEvent(state, batch, event, eventIndex, rawSplices, rawCursor);
        state.outputEventsObserved += 1;
        if (typeof cost === "number") {
          creditBytes += cost;
          state.outputBytesWritten += cost;
        }
        if (state.failed || state.terminated) break;
      }
      if (!state.failed && rawSplices !== undefined && rawCursor.value !== rawSplices.length) {
        return yield* failSession(state, `raw splice count mismatch at batch ${batch.batchSeq}`);
      }
      yield* replenishCredit(state, creditBytes);
    });

    const outputWorker = (state: SessionState): Effect.Effect<void> => {
      const loop: Effect.Effect<void, never> = Effect.suspend(() =>
        state.outputDrained || state.failed || state.terminating
          ? Effect.void
          : Queue.take(state.queue).pipe(
              Effect.flatMap((batch) => processBatch(state, batch)),
              Effect.andThen(loop),
            ),
      );
      return loop.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) || state.failed || state.terminating || state.outputDrained
            ? Effect.void
            : failSession(state, `daemon-front output worker failure: ${cause.toString()}`),
        ),
      );
    };

    const poold: PooldClient.PooldClientService = yield* PooldClient.make({
      captureProvEventRawLines: captureRawLines,
      onProvEvents: (sessionId, batchSeq, events, rawLine) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminating) return Effect.void;
        Queue.offerUnsafe(state.queue, { batchSeq, events, rawLine });
        return Effect.void;
      },
      onProvStderr: (sessionId, seq, bytesBase64) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminating) return Effect.void;
        if (seq !== state.expectedStderrSeq) {
          return failSession(
            state,
            `daemon stderr sequence gap: expected ${state.expectedStderrSeq}, got ${seq}`,
          );
        }
        state.expectedStderrSeq += 1;
        const stderrBytes = Buffer.from(bytesBase64, "base64");
        state.stderrFramesObserved += 1;
        state.stderrBytesObserved += stderrBytes.byteLength;
        const text = state.stderrDecoder.decode(stderrBytes, {
          stream: true,
        });
        state.stderrTail = appendStderrTail(state.stderrTail, text);
        return Effect.void;
      },
      onProvStderrEof: (sessionId) => {
        const state = sessions.get(sessionId);
        if (state === undefined) return Effect.void;
        state.stderrTail = appendStderrTail(state.stderrTail, state.stderrDecoder.decode());
        state.stderrEnded = true;
        return Effect.andThen(
          Deferred.succeed(state.stderrEofDeferred, undefined),
          finishSessionIfReady(state),
        );
      },
      onProvExit: (sessionId, exitCode, signalCode, stats) => {
        const state = sessions.get(sessionId);
        if (state === undefined) return Effect.void;
        if (state.exitReceived) {
          return failSession(state, "daemon emitted a duplicate process exit");
        }
        state.exitReceived = true;
        state.exitCode = exitCode;
        state.signalCode = signalCode;
        return Effect.andThen(
          Deferred.succeed(state.exitDeferred, undefined),
          Effect.andThen(
            stats === undefined ? Effect.void : recordDaemonStats(state, stats),
            finishSessionIfReady(state),
          ),
        );
      },
      onProvFatal: (sessionId, reason) => {
        const state = sessions.get(sessionId);
        return state === undefined
          ? Effect.void
          : failSession(state, `daemon session fatal: ${reason}`);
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

    const processPlaneAvailable = yield* Effect.cached(
      poold.capabilities.pipe(
        Effect.map(
          (capabilities) =>
            capabilities.includes("prov-process") &&
            capabilities.includes("prov-process-stats") &&
            capabilities.includes("prov-process-codex"),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Provcore codex daemon-front process plane unavailable", {
            cause: error,
          }).pipe(Effect.as(false)),
        ),
      ),
    );

    const openCodexSession = Effect.fn("CodexDaemonFrontProcess.openCodexSession")(function* (
      input: CodexDaemonFrontOpenInput,
    ) {
      if (daemonDegraded || !(yield* processPlaneAvailable))
        return Option.none<CodexDaemonFrontSession>();
      const scope = yield* Scope.Scope;
      const daemonSessionId = `codex-daemon-front-${input.providerSessionId}-${nextDaemonSession++}`;
      const state: SessionState = {
        providerSessionId: input.providerSessionId,
        daemonSessionId,
        queue: yield* Queue.unbounded<BatchMessage>(),
        stderrDecoder: new NodeUtil.TextDecoder("utf-8"),
        textHandler: undefined,
        outputHandler: undefined,
        ingress: undefined,
        expectedBatchSeq: 1,
        expectedStderrSeq: 1,
        nextStdinSeq: 0,
        textSeqs: new Map(),
        pid: undefined,
        stderrTail: "",
        stderrEnded: false,
        exitCode: null,
        signalCode: null,
        exitDeferred: yield* Deferred.make<void>(),
        stderrEofDeferred: yield* Deferred.make<void>(),
        outputDrained: false,
        exitReceived: false,
        terminated: false,
        terminating: false,
        failed: false,
        failureReason: undefined,
        outputQueueByteCost: 0,
        startedAtMs: performance.now(),
        daemonStats: undefined,
        daemonStatsReported: false,
        terminalMetricsRecorded: false,
        evidenceLogged: false,
        finished: false,
        stdinFramesSent: 0,
        stdinBytesSent: 0,
        outputBatchesObserved: 0,
        outputEventsObserved: 0,
        outputBytesWritten: 0,
        stderrFramesObserved: 0,
        stderrBytesObserved: 0,
      };
      sessions.set(daemonSessionId, state);
      const ack = yield* poold
        .provSpawn({
          sessionId: daemonSessionId,
          provider: "codex-app-server",
          mode: "semantic",
          argv: input.argv,
          ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
          ...(input.env === undefined ? {} : { env: input.env }),
          ...(input.shell === undefined ? {} : { shell: input.shell }),
          config: { flushIntervalMs: 50, batchByteCap: 256 * 1024, batchEventCap: 256 },
          initialOutputCreditBytes: OUTPUT_CREDIT_INITIAL_BYTES,
        })
        .pipe(
          Effect.tapError(() =>
            Effect.andThen(
              Metrics.increment(Metrics.provcoreDaemonfrontSessionsTotal, {
                provider: "codex",
                outcome: "spawn_failed",
              }),
              Effect.sync(() => sessions.delete(daemonSessionId)),
            ),
          ),
        );
      state.pid = ack.pid;
      yield* Metrics.increment(Metrics.provcoreDaemonfrontSessionsTotal, {
        provider: "codex",
        outcome: "opened",
      });
      yield* Effect.logInfo("Provcore codex daemon-front process opened", {
        providerSessionId: state.providerSessionId,
        daemonSessionId,
        pid: ack.pid,
      });

      const writeStdin = (chunk: string | Uint8Array) => {
        if (!transportUsable || state.failed || state.terminating || state.exitReceived) {
          return Effect.fail(
            PlatformError.systemError({
              _tag: "BadResource",
              module: "CodexDaemonFrontProcess",
              method: "stdin",
              description: "daemon-front child stdin is closed",
            }),
          );
        }
        const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
        return poold
          .provStdin({
            sessionId: daemonSessionId,
            seq: state.nextStdinSeq++,
            bytesBase64: bytes.toString("base64"),
          })
          .pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                state.stdinFramesSent += 1;
                state.stdinBytesSent += bytes.byteLength;
              }),
            ),
            Effect.mapError((cause) =>
              PlatformError.systemError({
                _tag: "Unknown",
                module: "CodexDaemonFrontProcess",
                method: "stdin",
                description: "daemon-front stdin write failed",
                cause,
              }),
            ),
          );
      };

      const close = Effect.suspend(() => {
        if (state.terminating || state.failed) return Effect.void;
        state.terminating = true;
        sessions.delete(daemonSessionId);
        const terminateDaemon = transportUsable
          ? poold.provTerminate(daemonSessionId).pipe(
              Effect.flatMap((stats) =>
                stats === undefined ? Effect.void : recordDaemonStats(state, stats),
              ),
              Effect.catch((error) =>
                Effect.logWarning("codex daemon-front terminate failed", {
                  daemonSessionId,
                  cause: error,
                }),
              ),
            )
          : Effect.void;
        return Queue.shutdown(state.queue).pipe(
          Effect.andThen(terminateDaemon),
          Effect.andThen(recordSessionTerminal(state, "terminated")),
          Effect.andThen(logSessionEvidence(state, "terminated")),
        );
      });
      yield* Scope.addFinalizer(scope, close);

      const stdio = Stdio.make({
        args: Effect.succeed([]),
        stdin: Stream.empty,
        stdout: () => Sink.forEach(writeStdin),
        stderr: () => Sink.drain,
      });
      const attach = Effect.fn("CodexDaemonFrontProcess.attach")(function* (
        client: CodexClient.CodexAppServerClient["Service"],
      ) {
        if (client.externalIngress === undefined) {
          return yield* failSession(state, "client was not built with external ingress");
        }
        state.ingress = client.externalIngress;
        if (state.failureReason !== undefined) {
          return yield* client.externalIngress.terminate(transportError(state.failureReason));
        }
        yield* outputWorker(state).pipe(Effect.forkIn(yield* Scope.Scope));
      });
      // Mirrors the legacy makeTerminationError shape: the exit status arrives
      // on the same lane right behind the terminal batch, and the protocol's
      // 250ms grace covers the wire hop; stderr EOF was already awaited above.
      const terminationError = Effect.gen(function* () {
        yield* Deferred.await(state.exitDeferred);
        const stderr = stderrExcerpt(state.stderrTail);
        return new CodexErrors.CodexAppServerProcessExitedError({
          ...(state.exitCode === null ? {} : { code: state.exitCode }),
          ...(state.pid === undefined ? {} : { pid: state.pid }),
          ...(stderr === undefined ? {} : { stderr }),
        });
      });
      const mirror: CodexDaemonFrontSession["mirror"] = {
        handleTextIncrement: (handler) =>
          Effect.sync(() => {
            state.textHandler = handler;
          }),
        handleOutputIncrement: (handler) =>
          Effect.sync(() => {
            state.outputHandler = handler;
          }),
      };
      return Option.some<CodexDaemonFrontSession>({
        daemonSessionId,
        pid: ack.pid,
        stdio,
        terminationError,
        mirror,
        attach,
        close,
      });
    });

    return CodexDaemonFrontProcess.of({
      modeEnabled: true,
      daemonPid: poold.daemonPid,
      provStats: poold.provStats,
      openCodexSession,
    });
  }),
);
