// @effect-diagnostics nodeBuiltinImport:off - incremental exactness digests are validation-only.
// @effect-diagnostics runEffectInsideEffect:off - daemon callbacks are synchronous and intentionally fork reporting outside the ingestion fiber.
import * as NodeCrypto from "node:crypto";

import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import type * as CodexClient from "effect-codex-app-server/client";
import type { CodexAppServerProtocolLogEvent } from "effect-codex-app-server/protocol";
import * as HostProcess from "@stego-dev/shared/HostProcess";

import * as Metrics from "../observability/Metrics.ts";
import * as PooldClient from "../pool/PooldClient.ts";

const BYTE_QUEUE_CAPACITY = 128;
const BYTE_QUEUE_MAX_BYTES = 8 * 1024 * 1024;
const BYTE_BATCH_CAP = 64 * 1024;
const PASSTHROUGH_BACKLOG_MAX_FRAMES = 512;
const PASSTHROUGH_BACKLOG_MAX_CHARS = 2 * 1024 * 1024;
const SAMPLE_RING_CAPACITY = 8;
const DIVERGENCE_CAPACITY = 32;

const TEXT_METHODS = {
  "item/agentMessage/delta": { stream: "agent" },
  "item/plan/delta": { stream: "plan" },
  "item/reasoning/summaryTextDelta": { stream: "reasoningSummary", index: "summaryIndex" },
  "item/reasoning/textDelta": { stream: "reasoningContent", index: "contentIndex" },
} as const;
type TextMethod = keyof typeof TEXT_METHODS;

type PumpMessage =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "eof" }
  | { readonly kind: "close" };

interface ProductionLine {
  readonly ordinal: number;
  readonly text: string;
  claimed: boolean;
}

interface DeltaSample {
  readonly source: "production" | "daemon";
  readonly textHead: string;
  readonly textLength: number;
  readonly frameOrdinal?: number;
  readonly batchSeq?: number;
  readonly eventIndex?: number;
  readonly seq?: number;
}

interface Accumulator {
  readonly hash: ReturnType<typeof NodeCrypto.createHash>;
  readonly pendingChunks: Array<string>;
  pendingChars: number;
  length: number;
  count: number;
  tail: string;
  readonly samples: Array<DeltaSample>;
}

export interface ProvcoreShadowDivergence {
  readonly kind: string;
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly context: Readonly<Record<string, unknown>>;
}

export interface ProvcoreShadowDiagnostics {
  readonly enabled: true;
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly byteChunksObserved: number;
  readonly bytesObserved: number;
  readonly byteFramesSent: number;
  readonly eofEnqueued: boolean;
  readonly eofSent: boolean;
  readonly passthroughCompared: number;
  readonly textKeysCompared: number;
  readonly outputKeysCompared: number;
  readonly degradedReason?: string;
  readonly degradedContext?: unknown;
  readonly productionTermination?: unknown;
  readonly daemonTermination?: unknown;
  readonly divergences: ReadonlyArray<ProvcoreShadowDivergence>;
}

export interface CodexShadowSession {
  readonly daemonSessionId: string;
  readonly observeStdoutBytes: (chunk: Uint8Array) => void;
  readonly observeStdoutEnd: () => void;
  readonly protocolLogger: (event: CodexAppServerProtocolLogEvent) => Effect.Effect<void>;
  readonly attach: (
    client: CodexClient.CodexAppServerClient["Service"],
  ) => Effect.Effect<void, never, Scope.Scope>;
  readonly awaitSettled: Effect.Effect<void>;
  readonly diagnostics: Effect.Effect<ProvcoreShadowDiagnostics>;
}

const DIGEST_FLUSH_CHARS = 4096;

const makeAccumulator = (): Accumulator => ({
  hash: NodeCrypto.createHash("sha256"),
  pendingChunks: [],
  pendingChars: 0,
  length: 0,
  count: 0,
  tail: "",
  samples: [],
});

// Small deltas dominate real streams. Coalesce a bounded amount per key before
// entering native SHA-256 so validation retains a collision-resistant exactness
// digest without one native hash transition per provider frame.
const flushAccumulatorDigest = (accumulator: Accumulator) => {
  if (accumulator.pendingChunks.length === 0) return;
  accumulator.hash.update(accumulator.pendingChunks.join(""), "utf8");
  accumulator.pendingChunks.length = 0;
  accumulator.pendingChars = 0;
};

const updateAccumulator = (accumulator: Accumulator, text: string, sample: DeltaSample) => {
  accumulator.pendingChunks.push(text);
  accumulator.pendingChars += text.length;
  if (accumulator.pendingChars >= DIGEST_FLUSH_CHARS) flushAccumulatorDigest(accumulator);
  accumulator.length += text.length;
  accumulator.count += 1;
  accumulator.tail = `${accumulator.tail}${text}`.slice(-256);
  accumulator.samples.push(sample);
  if (accumulator.samples.length > SAMPLE_RING_CAPACITY) accumulator.samples.shift();
};

const excerpt = (text: string) => text.slice(0, 256);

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

const terminationTagFromProduction = (error: unknown): string | undefined => {
  if (typeof error !== "object" || error === null) return undefined;
  const tag = Reflect.get(error, "_tag");
  if (
    tag === "CodexAppServerInputStreamEndedError" ||
    // Process-exit can win the protocol race after stdout has already reached EOF.
    // The ingestion byte-plane observes the same EOF either way.
    tag === "CodexAppServerProcessExitedError"
  )
    return "inputStreamEnded";
  if (tag === "CodexAppServerTransportError") return "transportError";
  if (tag === "CodexAppServerProtocolParseError") return "parseError";
  return undefined;
};

const payloadKey = (stream: string, turnId: string, itemId: string, index: number | undefined) =>
  `${stream}\u0000${turnId}\u0000${itemId}\u0000${index ?? ""}`;

interface SessionState {
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly queue: Queue.Queue<PumpMessage>;
  readonly settled: Deferred.Deferred<void>;
  readonly stopPump: Deferred.Deferred<void>;
  reportDivergence: (kind: string, context: Readonly<Record<string, unknown>>) => void;
  reportDegraded: (reason: string, context?: Readonly<Record<string, unknown>>) => void;
  byteChunksObserved: number;
  bytesObserved: number;
  queuedBytes: number;
  byteFramesSent: number;
  eofSent: boolean;
  passthroughCompared: number;
  textKeysCompared: number;
  outputKeysCompared: number;
  degradedReason?: string;
  degradedContext?: unknown;
  productionTermination?: unknown;
  daemonTermination?: unknown;
  productionFinalized: boolean;
  eofEnqueued: boolean;
  daemonFinalized: boolean;
  nextLineOrdinal: number;
  finished: boolean;
  openLine: ProductionLine | undefined;
  productionPassthrough: Array<{ ordinal: number; text: string }>;
  daemonPassthrough: Array<{ batchSeq: number; eventIndex: number; text: string }>;
  passthroughBacklogChars: number;
  productionText: Map<string, Accumulator>;
  daemonText: Map<string, Accumulator>;
  daemonTextSeq: Map<string, number>;
  productionOutput: Map<string, Accumulator>;
  daemonOutput: Map<string, Accumulator>;
  divergences: Array<ProvcoreShadowDivergence>;
}

const finishLine = (state: SessionState, line: ProductionLine) => {
  if (!line.claimed) {
    state.productionPassthrough.push({ ordinal: line.ordinal, text: line.text });
    state.passthroughBacklogChars += line.text.length;
  }
};

const drainPassthrough = (state: SessionState) => {
  while (state.productionPassthrough.length > 0 && state.daemonPassthrough.length > 0) {
    const production = state.productionPassthrough.shift()!;
    const daemon = state.daemonPassthrough.shift()!;
    state.passthroughBacklogChars -= production.text.length + daemon.text.length;
    state.passthroughCompared += 1;
    if (production.text !== daemon.text) {
      let firstDifference = 0;
      while (
        firstDifference < production.text.length &&
        firstDifference < daemon.text.length &&
        production.text[firstDifference] === daemon.text[firstDifference]
      ) {
        firstDifference += 1;
      }
      state.reportDivergence("passthrough-mismatch", {
        frameOrdinal: production.ordinal,
        batchSeq: daemon.batchSeq,
        eventIndex: daemon.eventIndex,
        firstDifference,
        productionHead: excerpt(production.text.slice(Math.max(0, firstDifference - 32))),
        daemonHead: excerpt(daemon.text.slice(Math.max(0, firstDifference - 32))),
        productionLength: production.text.length,
        daemonLength: daemon.text.length,
      });
    }
  }
  if (
    state.productionPassthrough.length + state.daemonPassthrough.length >
      PASSTHROUGH_BACKLOG_MAX_FRAMES ||
    state.passthroughBacklogChars > PASSTHROUGH_BACKLOG_MAX_CHARS
  ) {
    state.reportDegraded("passthrough-backlog-limit", {
      productionPending: state.productionPassthrough.length,
      daemonPending: state.daemonPassthrough.length,
      backlogChars: state.passthroughBacklogChars,
    });
    state.productionPassthrough.length = 0;
    state.daemonPassthrough.length = 0;
    state.passthroughBacklogChars = 0;
  }
};

const compareAccumulatorMaps = (
  state: SessionState,
  kind: "text" | "output",
  production: Map<string, Accumulator>,
  daemon: Map<string, Accumulator>,
) => {
  const keys = new Set([...production.keys(), ...daemon.keys()]);
  let compared = 0;
  for (const key of keys) {
    const expected = production.get(key);
    const actual = daemon.get(key);
    compared += 1;
    if (expected === undefined || actual === undefined) {
      state.reportDivergence(`${kind}-key-missing`, {
        key,
        side: expected === undefined ? "production" : "daemon",
        productionCount: expected?.count ?? 0,
        daemonCount: actual?.count ?? 0,
      });
      continue;
    }
    flushAccumulatorDigest(expected);
    flushAccumulatorDigest(actual);
    const expectedHash = expected.hash.digest("hex");
    const actualHash = actual.hash.digest("hex");
    if (expectedHash !== actualHash || expected.length !== actual.length) {
      state.reportDivergence(`${kind}-cumulative-mismatch`, {
        key,
        productionLength: expected.length,
        daemonLength: actual.length,
        productionCount: expected.count,
        daemonCount: actual.count,
        productionHash: expectedHash,
        daemonHash: actualHash,
        productionTail: expected.tail,
        daemonTail: actual.tail,
        productionSamples: expected.samples,
        daemonSamples: actual.samples,
      });
    }
  }
  return compared;
};

const compareTerminations = (state: SessionState) => {
  const productionTag = terminationTagFromProduction(state.productionTermination);
  const daemon = state.daemonTermination as
    | { readonly tag?: unknown; readonly operation?: unknown }
    | undefined;
  const daemonTag = typeof daemon?.tag === "string" ? daemon.tag : undefined;
  if (productionTag !== daemonTag) {
    state.reportDivergence("termination-mismatch", {
      productionTag,
      daemonTag,
      productionTermination: state.productionTermination,
      daemonTermination: state.daemonTermination,
    });
  }
};

const makeSessionState = Effect.fnUntraced(function* (
  providerSessionId: string,
  daemonSessionId: string,
  onDegraded: (state: SessionState) => void,
) {
  const queue = yield* Queue.bounded<PumpMessage>(BYTE_QUEUE_CAPACITY);
  const settled = yield* Deferred.make<void>();
  const stopPump = yield* Deferred.make<void>();

  const state: SessionState = {
    providerSessionId,
    daemonSessionId,
    queue,
    settled,
    stopPump,
    reportDivergence: undefined as never,
    reportDegraded: undefined as never,
    byteChunksObserved: 0,
    bytesObserved: 0,
    queuedBytes: 0,
    byteFramesSent: 0,
    eofSent: false,
    passthroughCompared: 0,
    textKeysCompared: 0,
    outputKeysCompared: 0,
    productionFinalized: false,
    eofEnqueued: false,
    daemonFinalized: false,
    nextLineOrdinal: 0,
    finished: false,
    productionPassthrough: [],
    daemonPassthrough: [],
    passthroughBacklogChars: 0,
    productionText: new Map(),
    daemonText: new Map(),
    daemonTextSeq: new Map(),
    productionOutput: new Map(),
    daemonOutput: new Map(),
    divergences: [],
    openLine: undefined,
  };

  const completeSettled = () =>
    Effect.suspend(() => {
      if (state.finished) return Effect.void;
      state.finished = true;
      return Deferred.succeed(settled, undefined).pipe(Effect.asVoid);
    });

  state.reportDivergence = (kind, context) => {
    if (state.degradedReason !== undefined) return;
    const divergence: ProvcoreShadowDivergence = {
      kind,
      providerSessionId,
      daemonSessionId,
      context,
    };
    if (state.divergences.length < DIVERGENCE_CAPACITY) state.divergences.push(divergence);
    Effect.runFork(
      Effect.andThen(
        Metrics.increment(Metrics.provcoreShadowDivergencesTotal, { kind }),
        Effect.logWarning("Provcore shadow divergence", divergence),
      ),
    );
  };

  state.reportDegraded = (reason, context = {}) => {
    if (state.degradedReason !== undefined) return;
    state.degradedReason = reason;
    state.degradedContext = context;
    Effect.runFork(
      Effect.andThen(
        Metrics.increment(Metrics.provcoreShadowDegradedTotal, { reason }),
        Effect.logWarning("Provcore shadow degraded", {
          providerSessionId,
          daemonSessionId,
          reason,
          ...context,
        }),
      ),
    );
    Effect.runFork(Deferred.succeed(stopPump, undefined));
    onDegraded(state);
    Effect.runFork(completeSettled());
  };

  return state;
});

const guardObservation = (state: SessionState, operation: string, observe: () => void) => {
  if (state.finished || state.degradedReason !== undefined) return;
  try {
    observe();
  } catch (cause) {
    try {
      state.reportDegraded("shadow-observation-failure", {
        operation,
        cause: cause instanceof Error ? cause.message : String(cause),
      });
    } catch {
      // The shadow is validation-only; even degradation reporting must not escape.
    }
  }
};

const updateTextAccumulator = (
  map: Map<string, Accumulator>,
  key: string,
  text: string,
  sample: DeltaSample,
) => {
  const accumulator = map.get(key) ?? makeAccumulator();
  map.set(key, accumulator);
  updateAccumulator(accumulator, text, sample);
};

const observeProductionDelta = (
  state: SessionState,
  method: TextMethod,
  payload: {
    readonly turnId: string;
    readonly itemId: string;
    readonly delta: string;
    readonly summaryIndex?: number;
    readonly contentIndex?: number;
  },
) => {
  guardObservation(state, "production-text-delta", () => {
    if (state.openLine !== undefined) state.openLine.claimed = true;
    const descriptor = TEXT_METHODS[method];
    const index =
      "index" in descriptor
        ? payload[descriptor.index as "summaryIndex" | "contentIndex"]
        : undefined;
    updateTextAccumulator(
      state.productionText,
      payloadKey(descriptor.stream, payload.turnId, payload.itemId, index),
      payload.delta,
      {
        source: "production",
        textHead: excerpt(payload.delta),
        textLength: payload.delta.length,
        ...(state.openLine === undefined ? {} : { frameOrdinal: state.openLine.ordinal }),
      },
    );
  });
};

const observeProductionOutput = (
  state: SessionState,
  payload: {
    readonly turnId: string;
    readonly itemId: string;
    readonly delta: string;
  },
) => {
  guardObservation(state, "production-output-delta", () => {
    if (state.openLine !== undefined) state.openLine.claimed = true;
    updateTextAccumulator(
      state.productionOutput,
      payloadKey("output", payload.turnId, payload.itemId, undefined),
      payload.delta,
      {
        source: "production",
        textHead: excerpt(payload.delta),
        textLength: payload.delta.length,
        ...(state.openLine === undefined ? {} : { frameOrdinal: state.openLine.ordinal }),
      },
    );
  });
};

const observeDaemonBatch = (
  state: SessionState,
  batchSeq: number,
  events: ReadonlyArray<unknown>,
  rawLine: string,
) => {
  if (state.degradedReason !== undefined) return;
  const rawSplices = extractRawSplices(rawLine);
  let rawSpliceIndex = 0;
  events.forEach((event, eventIndex) => {
    if (typeof event !== "object" || event === null) {
      state.reportDivergence("daemon-event-shape", { batchSeq, eventIndex });
      return;
    }
    const kind = Reflect.get(event, "kind");
    if (kind === "raw") {
      const text = rawSplices[rawSpliceIndex];
      rawSpliceIndex += 1;
      if (text === undefined) {
        state.reportDivergence("raw-splice-missing", { batchSeq, eventIndex });
        return;
      }
      state.daemonPassthrough.push({ batchSeq, eventIndex, text });
      state.passthroughBacklogChars += text.length;
      drainPassthrough(state);
      return;
    }
    if (kind === "textInc") {
      const stream = Reflect.get(event, "stream");
      const turnId = Reflect.get(event, "turnId");
      const itemId = Reflect.get(event, "itemId");
      const text = Reflect.get(event, "text");
      const seq = Reflect.get(event, "seq");
      const index = Reflect.get(event, "index");
      if (
        typeof stream !== "string" ||
        typeof turnId !== "string" ||
        typeof itemId !== "string" ||
        typeof text !== "string" ||
        typeof seq !== "number"
      ) {
        state.reportDivergence("daemon-text-event-shape", { batchSeq, eventIndex });
        return;
      }
      const numericIndex = typeof index === "number" ? index : undefined;
      const key = payloadKey(stream, turnId, itemId, numericIndex);
      const expectedSeq = (state.daemonTextSeq.get(key) ?? 0) + 1;
      if (seq !== expectedSeq) {
        state.reportDivergence("text-increment-seq-gap", {
          batchSeq,
          eventIndex,
          key,
          expectedSeq,
          actualSeq: seq,
        });
      }
      state.daemonTextSeq.set(key, Math.max(seq, expectedSeq - 1));
      updateTextAccumulator(state.daemonText, key, text, {
        source: "daemon",
        textHead: excerpt(text),
        textLength: text.length,
        batchSeq,
        eventIndex,
        seq,
      });
      return;
    }
    if (kind === "outInc") {
      const turnId = Reflect.get(event, "turnId");
      const itemId = Reflect.get(event, "itemId");
      const text = Reflect.get(event, "text");
      if (typeof turnId !== "string" || typeof itemId !== "string" || typeof text !== "string") {
        state.reportDivergence("daemon-output-event-shape", { batchSeq, eventIndex });
        return;
      }
      updateTextAccumulator(
        state.daemonOutput,
        payloadKey("output", turnId, itemId, undefined),
        text,
        {
          source: "daemon",
          textHead: excerpt(text),
          textLength: text.length,
          batchSeq,
          eventIndex,
        },
      );
      return;
    }
    if (kind === "terminated") {
      state.daemonTermination = Reflect.get(event, "error");
      state.daemonFinalized = true;
    }
  });
  if (rawSpliceIndex !== rawSplices.length) {
    state.reportDivergence("raw-splice-count-mismatch", {
      batchSeq,
      rawEvents: events.filter((event) => Reflect.get(event as object, "kind") === "raw").length,
      rawSplices: rawSplices.length,
    });
  }
};

const finalizeComparison = Effect.fnUntraced(function* (state: SessionState) {
  if (
    state.finished ||
    state.degradedReason !== undefined ||
    !state.productionFinalized ||
    !state.daemonFinalized
  ) {
    return;
  }
  if (state.openLine !== undefined) {
    const finalLine = state.openLine;
    state.openLine = undefined;
    const productionTag = terminationTagFromProduction(state.productionTermination);
    if (!(productionTag === "parseError" && finalLine.claimed === false))
      finishLine(state, finalLine);
  }
  drainPassthrough(state);
  if (state.productionPassthrough.length !== 0 || state.daemonPassthrough.length !== 0) {
    state.reportDivergence("passthrough-count-mismatch", {
      productionPending: state.productionPassthrough.length,
      daemonPending: state.daemonPassthrough.length,
      productionNext: state.productionPassthrough[0],
      daemonNext: state.daemonPassthrough[0],
    });
  }
  state.textKeysCompared = compareAccumulatorMaps(
    state,
    "text",
    state.productionText,
    state.daemonText,
  );
  state.outputKeysCompared = compareAccumulatorMaps(
    state,
    "output",
    state.productionOutput,
    state.daemonOutput,
  );
  compareTerminations(state);
  state.finished = true;
  yield* Deferred.succeed(state.settled, undefined).pipe(Effect.asVoid);
});

const diagnosticsOf = (state: SessionState): ProvcoreShadowDiagnostics => ({
  enabled: true,
  providerSessionId: state.providerSessionId,
  daemonSessionId: state.daemonSessionId,
  byteChunksObserved: state.byteChunksObserved,
  bytesObserved: state.bytesObserved,
  byteFramesSent: state.byteFramesSent,
  eofEnqueued: state.eofEnqueued,
  eofSent: state.eofSent,
  passthroughCompared: state.passthroughCompared,
  textKeysCompared: state.textKeysCompared,
  outputKeysCompared: state.outputKeysCompared,
  ...(state.degradedReason === undefined ? {} : { degradedReason: state.degradedReason }),
  ...(state.degradedContext === undefined ? {} : { degradedContext: state.degradedContext }),
  ...(state.productionTermination === undefined
    ? {}
    : { productionTermination: state.productionTermination }),
  ...(state.daemonTermination === undefined ? {} : { daemonTermination: state.daemonTermination }),
  divergences: [...state.divergences],
});

export interface ProviderIngestionShadowService {
  readonly openCodexSession: (input: {
    readonly providerSessionId: string;
  }) => Effect.Effect<Option.Option<CodexShadowSession>, never, Scope.Scope>;
}

export class ProviderIngestionShadow extends Context.Service<
  ProviderIngestionShadow,
  ProviderIngestionShadowService
>()("stego/provider/ProviderIngestionShadow") {}

/**
 * Opt-in pure shadow for the codex byte ingestion plane. Daemon results are never
 * fed back into production; comparator failures only degrade the shadow itself.
 */
export const layer = Layer.effect(
  ProviderIngestionShadow,
  Effect.gen(function* () {
    const layerEnvironment = yield* HostProcess.Environment;
    if (layerEnvironment.STEGO_PROVCORE_MODE !== "shadow") {
      return ProviderIngestionShadow.of({
        openCodexSession: Effect.fn("ProviderIngestionShadow.openCodexSession.disabled")(
          () => Effect.succeedNone,
        ),
      });
    }

    const sessions = new Map<string, SessionState>();
    let nextDaemonSession = 1;

    const degradeAll = (message: string) => {
      for (const state of sessions.values()) {
        state.reportDegraded("daemon-uncorrelated-error", { message });
      }
    };

    const poold = yield* PooldClient.make({
      captureProvEventRawLines: true,
      onProvEvents: (sessionId, batchSeq, events, rawLine) =>
        Effect.sync(() => {
          const state = sessions.get(sessionId);
          if (state === undefined) return;
          guardObservation(state, "daemon-batch", () => {
            observeDaemonBatch(state, batchSeq, events, rawLine);
          });
          if (state.daemonFinalized) {
            sessions.delete(sessionId);
            Effect.runFork(finalizeComparison(state));
          }
        }),
      onUncorrelatedError: (message) => Effect.sync(() => degradeAll(message)),
    });

    const pumpSession = Effect.fnUntraced(function* (state: SessionState) {
      const capabilities = yield* poold.capabilities;
      if (!capabilities.includes("provcore")) {
        state.reportDegraded("daemon-missing-provcore-capability", { capabilities });
        return;
      }
      yield* poold.provOpen({
        sessionId: state.daemonSessionId,
        provider: "codex-app-server",
        config: {},
      });
      let nextSeq = 0;
      for (;;) {
        const stopped: PumpMessage = { kind: "close" };
        const first = yield* Effect.race(
          Queue.take(state.queue),
          Deferred.await(state.stopPump).pipe(Effect.as(stopped)),
        );
        const byteParts: Array<Uint8Array> = [];
        let totalBytes = 0;
        let terminal: PumpMessage | undefined;
        const addMessage = (message: PumpMessage) => {
          if (message.kind === "bytes" && totalBytes < BYTE_BATCH_CAP) {
            byteParts.push(message.bytes);
            totalBytes += message.bytes.byteLength;
            state.queuedBytes -= message.bytes.byteLength;
          } else if (message.kind !== "bytes") {
            terminal = message;
          }
        };
        addMessage(first);
        for (;;) {
          if (terminal !== undefined || totalBytes >= BYTE_BATCH_CAP) break;
          const next = yield* Queue.poll(state.queue);
          if (Option.isNone(next)) break;
          addMessage(next.value);
        }
        if (byteParts.length > 0) {
          const bytes =
            byteParts.length === 1
              ? Buffer.from(
                  byteParts[0]!.buffer,
                  byteParts[0]!.byteOffset,
                  byteParts[0]!.byteLength,
                )
              : Buffer.concat(
                  byteParts.map((part) =>
                    Buffer.from(part.buffer, part.byteOffset, part.byteLength),
                  ),
                );
          yield* poold.provInBytes({
            sessionId: state.daemonSessionId,
            seq: nextSeq,
            bytesBase64: bytes.toString("base64"),
          });
          nextSeq += 1;
          state.byteFramesSent += 1;
        }
        if (terminal?.kind === "eof") {
          yield* poold.provInEof(state.daemonSessionId);
          state.eofSent = true;
          return;
        }
        if (terminal?.kind === "close") {
          yield* poold.provClose(state.daemonSessionId).pipe(Effect.ignore);
          state.reportDegraded("session-closed-before-eof");
          return;
        }
      }
    });

    const openCodexSession = Effect.fn("ProviderIngestionShadow.openCodexSession")(
      function* (input: { readonly providerSessionId: string }) {
        const scope = yield* Scope.Scope;
        const daemonSessionId = `codex-shadow-${input.providerSessionId}-${nextDaemonSession++}`;
        const state = yield* makeSessionState(
          input.providerSessionId,
          daemonSessionId,
          (degraded) => {
            sessions.delete(degraded.daemonSessionId);
          },
        );
        sessions.set(daemonSessionId, state);

        const enqueue = (message: PumpMessage) => {
          if (state.degradedReason !== undefined || state.finished) return;
          if (
            message.kind === "bytes" &&
            state.queuedBytes + message.bytes.byteLength > BYTE_QUEUE_MAX_BYTES
          ) {
            state.reportDegraded("byte-queue-full", {
              capacity: BYTE_QUEUE_CAPACITY,
              maxBytes: BYTE_QUEUE_MAX_BYTES,
              queuedBytes: state.queuedBytes,
            });
            return;
          }
          if (!Queue.offerUnsafe(state.queue, message)) {
            state.reportDegraded("byte-queue-full", {
              capacity: BYTE_QUEUE_CAPACITY,
              maxBytes: BYTE_QUEUE_MAX_BYTES,
              queuedBytes: state.queuedBytes,
            });
            return;
          }
          if (message.kind === "bytes") state.queuedBytes += message.bytes.byteLength;
        };

        yield* pumpSession(state).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              state.reportDegraded("daemon-pump-failure", { cause: cause.toString() });
            }),
          ),
          Effect.forkDetach,
        );

        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            enqueue({ kind: "close" });
          }),
        );

        const markProductionTermination = (error: unknown) => {
          if (!state.eofEnqueued) {
            state.eofEnqueued = true;
            enqueue({ kind: "eof" });
          }
          state.productionTermination = error;
          state.productionFinalized = true;
        };

        const session: CodexShadowSession = {
          daemonSessionId,
          observeStdoutBytes: (chunk) => {
            state.byteChunksObserved += 1;
            state.bytesObserved += chunk.byteLength;
            // Child stdout chunks are owned by this read and neither Node nor the protocol
            // decoder mutates them after emission; queueing the view avoids another copy.
            enqueue({ kind: "bytes", bytes: chunk });
          },
          observeStdoutEnd: () => {
            if (!state.eofEnqueued) {
              state.eofEnqueued = true;
              enqueue({ kind: "eof" });
            }
          },
          protocolLogger: (event) =>
            Effect.sync(() => {
              guardObservation(state, "protocol-line", () => {
                if (event.direction !== "incoming") return;
                if (event.stage === "raw" && typeof event.payload === "string") {
                  if (state.openLine !== undefined) {
                    const completed = state.openLine;
                    state.openLine = undefined;
                    finishLine(state, completed);
                  }
                  state.nextLineOrdinal += 1;
                  state.openLine = {
                    ordinal: state.nextLineOrdinal,
                    text: event.payload,
                    claimed: false,
                  };
                  drainPassthrough(state);
                  return;
                }
              });
            }),
          attach: Effect.fn("ProviderIngestionShadow.attach")(function* (client) {
            for (const method of Object.keys(TEXT_METHODS) as Array<TextMethod>) {
              yield* client.handleServerNotification(method, (payload) =>
                Effect.sync(() => observeProductionDelta(state, method, payload)),
              );
            }
            yield* client.handleServerNotification("item/commandExecution/outputDelta", (payload) =>
              Effect.sync(() => observeProductionOutput(state, payload)),
            );
            const clientScope = yield* Scope.Scope;
            yield* client.awaitTermination.pipe(
              Effect.match({
                onFailure: (error) => {
                  markProductionTermination(error);
                },
                onSuccess: () => {
                  markProductionTermination({ _tag: "UnexpectedSuccess" });
                },
              }),
              Effect.andThen(finalizeComparison(state)),
              Effect.forkIn(clientScope),
            );
          }),
          awaitSettled: Deferred.await(state.settled),
          diagnostics: Effect.sync(() => diagnosticsOf(state)),
        };
        return Option.some(session);
      },
    );

    return ProviderIngestionShadow.of({ openCodexSession });
  }),
);
