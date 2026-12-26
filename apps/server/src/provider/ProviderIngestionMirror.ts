import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as CodexClient from "effect-codex-app-server/client";
import * as CodexErrors from "effect-codex-app-server/errors";
import type { ChildProcessSpawner } from "effect/process";
import * as HostProcess from "@stego-dev/shared/HostProcess";

import * as PooldClient from "../pool/PooldClient.ts";
import { supportsProvcoreReducer } from "./provcoreCapabilities.ts";

const BATCH_QUEUE_CAPACITY = 8;
const TEXT_STREAMS = new Set(["agent", "plan", "reasoningSummary", "reasoningContent"]);

const isProvcoreMirrorMode = (mode: string | undefined) => mode === "mirror" || mode === "cutover";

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
  textHandler: TextIncrementHandler | undefined;
  outputHandler: OutputIncrementHandler | undefined;
  ingress: CodexClient.CodexAppServerClient["Service"]["externalIngress"] | undefined;
  expectedBatchSeq: number;
  readonly textSeqs: Map<string, number>;
  terminated: boolean;
  failed: boolean;
  failureReason: string | undefined;
}

export interface CodexMirrorSession {
  readonly daemonSessionId: string;
  readonly mirror: NonNullable<CodexClient.CodexAppServerClient["Service"]["provcoreMirror"]>;
  readonly attach: (input: {
    readonly handle: Pick<ChildProcessSpawner.ChildProcessHandle, "stdout">;
    readonly client: CodexClient.CodexAppServerClient["Service"];
  }) => Effect.Effect<void, never, Scope.Scope>;
}

export interface ProviderIngestionMirrorService {
  readonly daemonPid: Effect.Effect<Option.Option<number>, never>;
  readonly openCodexSession: (input: {
    readonly providerSessionId: string;
  }) => Effect.Effect<Option.Option<CodexMirrorSession>, never, Scope.Scope>;
}

export class ProviderIngestionMirror extends Context.Service<
  ProviderIngestionMirror,
  ProviderIngestionMirrorService
>()("stego/provider/ProviderIngestionMirror") {}

// Raw passthrough frames are verbatim JSON splices inside the daemon batch line;
// parsing the outer batch alone cannot recover their original bytes.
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

const mirrorTransportError = (reason: string) =>
  new CodexErrors.CodexAppServerTransportError({
    operation: "read-input-stream",
    cause: new Error(`Provcore mirror ingestion failed: ${reason}`),
  });

const parseJsonUnsafe = (
  line: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } => {
  try {
    return { ok: true, value: JSON.parse(line) };
  } catch {
    return { ok: false };
  }
};

const translatedTermination = (error: unknown): CodexErrors.CodexAppServerError => {
  const record = typeof error === "object" && error !== null ? error : {};
  const tag = Reflect.get(record, "tag");
  const operation = Reflect.get(record, "operation");
  const method = Reflect.get(record, "method");
  const requestId = Reflect.get(record, "requestId");
  const payloadKind = Reflect.get(record, "payloadKind");
  const presentFields = Reflect.get(record, "presentFields");
  if (tag === "inputStreamEnded") return new CodexErrors.CodexAppServerInputStreamEndedError({});
  if (tag === "transportError") {
    return new CodexErrors.CodexAppServerTransportError({
      operation: "read-input-stream",
      cause: new Error("Provcore reported a transport ingestion failure."),
    });
  }
  return new CodexErrors.CodexAppServerProtocolParseError({
    operation: operation === "decode-wire-message" ? "decode-wire-message" : "route-wire-message",
    ...(typeof method === "string" ? { method } : {}),
    ...(typeof requestId === "string" ? { requestId } : {}),
    ...(typeof payloadKind === "string" ? { payloadKind: payloadKind as never } : {}),
    ...(Array.isArray(presentFields) ? { presentFields: presentFields as never } : {}),
  });
};

/**
 * Production cutover consumer for daemon provEvents. Once attached there is no
 * mid-stream fallback: daemon loss, wire loss, or wire duplication is a fatal
 * session error, so no frame can be silently dropped or replayed twice.
 */
export const layer = Layer.effect(
  ProviderIngestionMirror,
  Effect.gen(function* () {
    const layerEnvironment = yield* HostProcess.Environment;
    if (!isProvcoreMirrorMode(layerEnvironment.STEGO_PROVCORE_MODE)) {
      return ProviderIngestionMirror.of({
        daemonPid: Effect.succeedNone,
        openCodexSession: Effect.fn("ProviderIngestionMirror.openCodexSession.disabled")(
          () => Effect.succeedNone,
        ),
      });
    }

    const sessions = new Map<string, SessionState>();
    let nextDaemonSession = 1;
    // After one daemon loss every later session in this server lifetime uses the
    // legacy path. Restarting the daemon is not treated as proof that the wire is safe.
    let daemonDegraded = false;

    const failSession = Effect.fnUntraced(function* (state: SessionState, reason: string) {
      if (state.failed || state.terminated) return;
      state.failed = true;
      state.failureReason = reason;
      sessions.delete(state.daemonSessionId);
      yield* Effect.logWarning("Provcore mirror session failed; session is fatal, not restarted", {
        providerSessionId: state.providerSessionId,
        daemonSessionId: state.daemonSessionId,
        reason,
      });
      yield* Queue.shutdown(state.queue);
      if (state.ingress !== undefined) {
        yield* state.ingress.terminate(mirrorTransportError(reason));
      }
    });

    const failAll = (reason: string) =>
      Effect.forEach([...sessions.values()], (state) => failSession(state, reason), {
        discard: true,
      });

    const poold = yield* PooldClient.make({
      captureProvEventRawLines: true,
      onProvEvents: (sessionId, batchSeq, events, rawLine) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminated) return Effect.void;
        // The bounded effectful offer is the backpressure edge: when the adapter is
        // behind, the daemon response pipe fills before any more child bytes are pumped.
        return Queue.offer(state.queue, { batchSeq, events, rawLine }).pipe(Effect.asVoid);
      },
      onUncorrelatedError: (message) => {
        daemonDegraded = true;
        return failAll(`daemon-protocol-error: ${message}`);
      },
      onSessionInvalidated: (error) => {
        daemonDegraded = true;
        return failAll(`daemon-exited: ${error.message}`);
      },
    });

    const processEvent = Effect.fnUntraced(function* (
      state: SessionState,
      batch: BatchMessage,
      event: unknown,
      eventIndex: number,
      rawSplices: ReadonlyArray<string>,
      rawCursor: { value: number },
    ) {
      const malformed = (detail: string) =>
        failSession(state, `${detail} at batch ${batch.batchSeq}.${eventIndex}`);
      if (typeof event !== "object" || event === null)
        return yield* malformed("malformed daemon event");
      const kind = Reflect.get(event, "kind");

      if (kind === "raw") {
        const splice = rawSplices[rawCursor.value++];
        if (splice === undefined) return yield* malformed("missing raw splice");
        const parsed = parseJsonUnsafe(splice);
        if (!parsed.ok) return yield* malformed("unparseable raw splice");
        const frame = parsed.value;
        if (state.ingress === undefined) {
          return yield* failSession(state, "daemon batch arrived before mirror attachment");
        }
        return yield* state.ingress.inject(frame, splice);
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
        ) {
          return yield* malformed("malformed text increment");
        }
        const key = `${stream}\u0000${turnId}\u0000${itemId}\u0000${index ?? ""}`;
        const expected = (state.textSeqs.get(key) ?? 0) + 1;
        if (seq !== expected) {
          return yield* failSession(
            state,
            `text increment sequence gap for ${key}: expected ${expected}, got ${seq}`,
          );
        }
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
        return;
      }

      if (kind === "outInc") {
        const turnId = Reflect.get(event, "turnId");
        const itemId = Reflect.get(event, "itemId");
        const text = Reflect.get(event, "text");
        if (typeof turnId !== "string" || typeof itemId !== "string" || typeof text !== "string") {
          return yield* malformed("malformed output increment");
        }
        if (state.outputHandler !== undefined) yield* state.outputHandler({ turnId, itemId, text });
        return;
      }

      if (kind === "terminated") {
        state.terminated = true;
        sessions.delete(state.daemonSessionId);
        if (state.ingress !== undefined) {
          yield* state.ingress.terminate(translatedTermination(Reflect.get(event, "error")));
        }
        return;
      }
      return yield* malformed("unknown daemon event kind");
    });

    const processBatch = Effect.fnUntraced(function* (state: SessionState, batch: BatchMessage) {
      if (batch.batchSeq !== state.expectedBatchSeq) {
        return yield* failSession(
          state,
          `batch sequence gap: expected ${state.expectedBatchSeq}, got ${batch.batchSeq}`,
        );
      }
      state.expectedBatchSeq += 1;
      const rawSplices = extractRawSplices(batch.rawLine);
      const rawCursor = { value: 0 };
      for (const [eventIndex, event] of batch.events.entries()) {
        yield* processEvent(state, batch, event, eventIndex, rawSplices, rawCursor);
        if (state.failed || state.terminated) return;
      }
      if (rawCursor.value !== rawSplices.length) {
        return yield* failSession(state, `raw splice count mismatch at batch ${batch.batchSeq}`);
      }
    });

    const openCodexSession = Effect.fn("ProviderIngestionMirror.openCodexSession")(
      function* (input: { readonly providerSessionId: string }) {
        if (daemonDegraded) return Option.none<CodexMirrorSession>();
        const scope = yield* Scope.Scope;
        const daemonSessionId = `codex-mirror-${input.providerSessionId}-${nextDaemonSession++}`;
        const opened = yield* Effect.gen(function* () {
          const capabilities = yield* poold.capabilities;
          if (!supportsProvcoreReducer(capabilities, "codex-app-server")) return false;
          yield* poold.provOpen({
            sessionId: daemonSessionId,
            provider: "codex-app-server",
            config: {},
          });
          return true;
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Provcore mirror unavailable; using legacy ingestion", {
              providerSessionId: input.providerSessionId,
              cause: error,
            }).pipe(Effect.as(false)),
          ),
        );
        if (!opened) return Option.none<CodexMirrorSession>();

        const state: SessionState = {
          providerSessionId: input.providerSessionId,
          daemonSessionId,
          queue: yield* Queue.bounded<BatchMessage>(BATCH_QUEUE_CAPACITY),
          textHandler: undefined,
          outputHandler: undefined,
          ingress: undefined,
          expectedBatchSeq: 1,
          textSeqs: new Map(),
          terminated: false,
          failed: false,
          failureReason: undefined,
        };
        sessions.set(daemonSessionId, state);

        const worker = Queue.take(state.queue).pipe(
          Effect.flatMap((batch) => processBatch(state, batch)),
          Effect.forever,
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : failSession(state, `mirror worker failure: ${cause.toString()}`),
          ),
        );

        const attach: CodexMirrorSession["attach"] = Effect.fn("ProviderIngestionMirror.attach")(
          function* ({ handle, client }) {
            if (client.externalIngress === undefined) {
              return yield* failSession(state, "client was not built with external ingress");
            }
            state.ingress = client.externalIngress;
            if (state.failureReason !== undefined) {
              return yield* client.externalIngress.terminate(
                mirrorTransportError(state.failureReason),
              );
            }
            yield* worker.pipe(Effect.forkIn(scope));
            let nextSeq = 0;
            const pump = Effect.gen(function* () {
              yield* handle.stdout.pipe(
                Stream.runForEach((chunk) =>
                  poold.provInBytes({
                    sessionId: daemonSessionId,
                    seq: nextSeq++,
                    bytesBase64: Buffer.from(
                      chunk.buffer,
                      chunk.byteOffset,
                      chunk.byteLength,
                    ).toString("base64"),
                  }),
                ),
              );
              yield* poold.provInEof(daemonSessionId);
            }).pipe(
              Effect.catchCause((cause) =>
                failSession(state, `byte pump failure: ${cause.toString()}`),
              ),
            );
            yield* pump.pipe(Effect.forkIn(scope));
            yield* Scope.addFinalizer(
              scope,
              Queue.shutdown(state.queue).pipe(
                Effect.andThen(poold.provClose(daemonSessionId).pipe(Effect.ignore)),
              ),
            );
          },
        );

        const mirror: CodexMirrorSession["mirror"] = {
          handleTextIncrement: (handler) =>
            Effect.sync(() => {
              state.textHandler = handler;
            }),
          handleOutputIncrement: (handler) =>
            Effect.sync(() => {
              state.outputHandler = handler;
            }),
        };
        return Option.some<CodexMirrorSession>({ daemonSessionId, mirror, attach });
      },
    );

    return ProviderIngestionMirror.of({ daemonPid: poold.daemonPid, openCodexSession });
  }),
);
