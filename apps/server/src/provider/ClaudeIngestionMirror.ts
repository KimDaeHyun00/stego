// @effect-diagnostics nodeBuiltinImport:off - the mirror bridge is inherently a Node stream adapter.
// @effect-diagnostics runEffectInsideEffect:off - the SDK spawn hook is synchronous; attachment starts the already-open pump in the background.
import * as NodeStream from "node:stream";

import type { SpawnedProcess as ClaudeSpawnedProcess } from "@anthropic-ai/claude-agent-sdk";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HostProcess from "@stego-dev/shared/HostProcess";

import * as PooldClient from "../pool/PooldClient.ts";
import * as ClaudeSpawnedProcessProxy from "./ClaudeSpawnedProcessProxy.ts";
import { supportsProvcoreReducer } from "./provcoreCapabilities.ts";

const BATCH_QUEUE_CAPACITY = 8;
const PROV_IN_BYTES_CAP = 64 * 1024;

type MirrorBatch = {
  readonly batchSeq: number;
  readonly events: ReadonlyArray<unknown>;
};

export interface ClaudeMirrorDiagnostics {
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly inputChunksObserved: number;
  readonly inputBytesObserved: number;
  readonly inputFramesSent: number;
  readonly eofSent: boolean;
  readonly daemonBatchesObserved: number;
  readonly daemonWireEventsObserved: number;
  readonly outputBytesWritten: number;
  readonly terminated: boolean;
  readonly failed: boolean;
  readonly failureReason?: string;
}

interface SessionState {
  readonly providerSessionId: string;
  readonly daemonSessionId: string;
  readonly queue: Queue.Queue<MirrorBatch>;
  readonly proxy: NodeStream.PassThrough;
  real: ClaudeSpawnedProcess | undefined;
  attached: boolean;
  inputClosed: boolean;
  inputChunksObserved: number;
  inputBytesObserved: number;
  inputFramesSent: number;
  eofSent: boolean;
  daemonBatchesObserved: number;
  daemonWireEventsObserved: number;
  outputBytesWritten: number;
  expectedBatchSeq: number;
  terminated: boolean;
  failed: boolean;
  failureReason: string | undefined;
}

export interface ClaudeMirrorSession {
  readonly daemonSessionId: string;
  /** Replace only the SDK-facing stdout object. Stdin and process control stay on the real child. */
  readonly wrapSpawnedProcess: (real: ClaudeSpawnedProcess) => ClaudeSpawnedProcess;
  /** End the mirror session when the SDK query is closed. Normal child EOF does not need this call. */
  readonly close: Effect.Effect<void>;
  readonly diagnostics: Effect.Effect<ClaudeMirrorDiagnostics>;
}

export interface ClaudeIngestionMirrorService {
  readonly daemonPid: Effect.Effect<Option.Option<number>, never>;
  readonly openClaudeSession: (input: {
    readonly providerSessionId: string;
  }) => Effect.Effect<Option.Option<ClaudeMirrorSession>>;
}

export class ClaudeIngestionMirror extends Context.Service<
  ClaudeIngestionMirror,
  ClaudeIngestionMirrorService
>()("stego/provider/ClaudeIngestionMirror") {}

const mirrorFatalError = (reason: string) =>
  new Error(`Provcore Claude mirror ingestion failed: ${reason}`);

class ClaudeMirrorStdoutError extends Schema.TaggedError<ClaudeMirrorStdoutError>()(
  "ClaudeMirrorStdoutError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Claude child stdout failed while mirror ingestion was active.";
  }
}

const writeProxy = (state: SessionState, bytes: Uint8Array) =>
  Effect.callback<void>((resume) => {
    if (state.proxy.destroyed || state.proxy.writableEnded) return resume(Effect.void);
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      state.proxy.off("drain", finish).off("close", finish).off("error", finish);
      resume(Effect.void);
    };
    state.proxy.once("drain", finish).once("close", finish).once("error", finish);
    if (state.proxy.write(bytes)) finish();
  });

const copyChunk = (chunk: Uint8Array | string): Buffer =>
  typeof chunk === "string"
    ? Buffer.from(chunk, "utf8")
    : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);

function* byteParts(bytes: Buffer): Generator<Buffer> {
  for (let offset = 0; offset < bytes.byteLength; offset += PROV_IN_BYTES_CAP) {
    yield bytes.subarray(offset, Math.min(bytes.byteLength, offset + PROV_IN_BYTES_CAP));
  }
}

/**
 * Production cutover bridge for Claude stream-json bytes. Once a child is wrapped
 * there is deliberately no reconstruction path: daemon loss or a broken wire order
 * destroys the proxy stdout and makes this SDK session fatal. Later sessions use
 * the legacy path only when the daemon transport itself was invalidated.
 */
export const layer = Layer.effect(
  ClaudeIngestionMirror,
  Effect.gen(function* () {
    const layerEnvironment = yield* HostProcess.Environment;
    if (layerEnvironment.STEGO_PROVCORE_CLAUDE_MODE !== "mirror") {
      return ClaudeIngestionMirror.of({
        daemonPid: Effect.succeedNone,
        openClaudeSession: Effect.fn("ClaudeIngestionMirror.openClaudeSession.disabled")(
          () => Effect.succeedNone,
        ),
      });
    }

    const sessions = new Map<string, SessionState>();
    let nextDaemonSession = 1;
    let daemonDegraded = false;

    const failSession = Effect.fnUntraced(function* (state: SessionState, reason: string) {
      if (state.failed || state.terminated) return;
      state.failed = true;
      state.failureReason = reason;
      sessions.delete(state.daemonSessionId);
      yield* Effect.logWarning("Provcore Claude mirror session failed; session is fatal", {
        providerSessionId: state.providerSessionId,
        daemonSessionId: state.daemonSessionId,
        reason,
      });
      yield* Queue.shutdown(state.queue);
      yield* Effect.sync(() => {
        try {
          state.real?.kill("SIGKILL");
        } catch {
          // The stdout error below is the session-fatal signal; process cleanup is best effort.
        }
        state.proxy.destroy(mirrorFatalError(reason));
      });
    });

    const failAll = (reason: string) =>
      Effect.forEach([...sessions.values()], (state) => failSession(state, reason), {
        discard: true,
      });

    const poold = yield* PooldClient.make({
      onProvEvents: (sessionId, batchSeq, events) => {
        const state = sessions.get(sessionId);
        if (state === undefined || state.failed || state.terminated) return Effect.void;
        // The bounded effectful offer is the backpressure edge. If the SDK is slow,
        // this daemon response pipe fills, provInBytes acknowledgements stop, and the
        // pull-based child stdout pump stops reading more bytes.
        return Queue.offer(state.queue, { batchSeq, events }).pipe(Effect.asVoid);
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

    const processBatch = Effect.fnUntraced(function* (state: SessionState, batch: MirrorBatch) {
      if (batch.batchSeq !== state.expectedBatchSeq) {
        return yield* failSession(
          state,
          `daemon batch sequence gap: expected ${state.expectedBatchSeq}, got ${batch.batchSeq}`,
        );
      }
      state.expectedBatchSeq += 1;
      state.daemonBatchesObserved += 1;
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
          const bytes = Buffer.from(bytesBase64, "base64");
          state.daemonWireEventsObserved += 1;
          state.outputBytesWritten += bytes.byteLength;
          yield* writeProxy(state, bytes);
          continue;
        }
        if (kind === "terminated") {
          state.terminated = true;
          sessions.delete(state.daemonSessionId);
          // Every earlier wireBytes event in this ordered stream has been written and
          // drained before this point, so EOF reaches the SDK only after the reducer's
          // final flush. This ordering is the cutover correctness invariant.
          yield* Effect.sync(() => state.proxy.end());
          return;
        }
        return yield* failSession(
          state,
          `unknown daemon event kind ${String(kind)} at batch ${batch.batchSeq}.${eventIndex}`,
        );
      }
    });

    const outputWorker = (state: SessionState): Effect.Effect<void> => {
      const loop: Effect.Effect<void, never> = Effect.suspend(() =>
        state.terminated || state.failed
          ? Effect.void
          : Queue.take(state.queue).pipe(
              Effect.flatMap((batch) => processBatch(state, batch)),
              Effect.andThen(loop),
            ),
      );
      return loop.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : state.failed || state.terminated
              ? Effect.void
              : failSession(state, `mirror output worker failure: ${cause.toString()}`),
        ),
      );
    };

    const openClaudeSession = Effect.fn("ClaudeIngestionMirror.openClaudeSession")(
      function* (input: { readonly providerSessionId: string }) {
        if (daemonDegraded) return Option.none<ClaudeMirrorSession>();
        const daemonSessionId = `claude-mirror-${input.providerSessionId}-${nextDaemonSession++}`;
        const opened = yield* Effect.gen(function* () {
          const capabilities = yield* poold.capabilities;
          if (!supportsProvcoreReducer(capabilities, "claude-stream-json")) return false;
          yield* poold.provOpen({
            sessionId: daemonSessionId,
            provider: "claude-stream-json",
            mode: "reducer",
            config: { flushIntervalMs: 50, batchByteCap: 256 * 1024, batchEventCap: 256 },
          });
          return true;
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Provcore Claude mirror unavailable; using legacy ingestion", {
              providerSessionId: input.providerSessionId,
              cause: error,
            }).pipe(Effect.as(false)),
          ),
        );
        if (!opened) return Option.none<ClaudeMirrorSession>();

        const state: SessionState = {
          providerSessionId: input.providerSessionId,
          daemonSessionId,
          queue: yield* Queue.bounded<MirrorBatch>(BATCH_QUEUE_CAPACITY),
          // One object carries the reducer's single ordered byte stream. Its write
          // backpressure is awaited in the output worker rather than dropping chunks.
          proxy: new NodeStream.PassThrough({ highWaterMark: 64 * 1024 }),
          real: undefined,
          attached: false,
          inputClosed: false,
          inputChunksObserved: 0,
          inputBytesObserved: 0,
          inputFramesSent: 0,
          eofSent: false,
          daemonBatchesObserved: 0,
          daemonWireEventsObserved: 0,
          outputBytesWritten: 0,
          expectedBatchSeq: 1,
          terminated: false,
          failed: false,
          failureReason: undefined,
        };
        sessions.set(daemonSessionId, state);
        // Destroying a stream with an Error must never become an uncaught exception if
        // failure happens before the SDK/readline attaches. The SDK still receives the
        // same stream error through readline; this listener only owns process safety.
        state.proxy.on("error", () => {});
        yield* outputWorker(state).pipe(Effect.forkDetach);

        const closeInput = Effect.gen(function* () {
          if (!state.inputClosed) {
            state.inputClosed = true;
            yield* poold.provClose(daemonSessionId).pipe(Effect.ignore);
          }
          yield* Queue.shutdown(state.queue);
        });

        const inputPump = Effect.gen(function* () {
          const real = state.real;
          if (real === undefined) {
            return yield* failSession(state, "mirror attached without a real child");
          }
          let nextSeq = 0;
          const chunks = Stream.fromAsyncIterable(
            real.stdout as AsyncIterable<Uint8Array | string>,
            (cause) => new ClaudeMirrorStdoutError({ cause }),
          );
          yield* Stream.runForEach(chunks, (chunk) => {
            const bytes = copyChunk(chunk);
            state.inputChunksObserved += 1;
            state.inputBytesObserved += bytes.byteLength;
            return Effect.forEach(
              byteParts(bytes),
              (part) =>
                poold.provInBytes({
                  sessionId: daemonSessionId,
                  seq: nextSeq++,
                  bytesBase64: part.toString("base64"),
                }),
              { discard: true },
            ).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  state.inputFramesSent = nextSeq;
                }),
              ),
            );
          });
          if (!state.inputClosed) {
            yield* poold.provInEof(daemonSessionId);
            state.eofSent = true;
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause) || state.inputClosed || state.terminated
              ? Effect.void
              : failSession(state, `byte pump failure: ${cause.toString()}`),
          ),
        );

        const session: ClaudeMirrorSession = {
          daemonSessionId,
          wrapSpawnedProcess: (real) => {
            if (state.attached) return real;
            state.attached = true;
            state.real = real;
            Effect.runFork(inputPump);
            return ClaudeSpawnedProcessProxy.makeClaudeSpawnedProcessProxy(real, state.proxy);
          },
          close: closeInput.pipe(
            Effect.andThen(
              Effect.sync(() => {
                sessions.delete(daemonSessionId);
                if (!state.terminated && !state.proxy.destroyed) state.proxy.end();
              }),
            ),
          ),
          diagnostics: Effect.sync((): ClaudeMirrorDiagnostics => {
            const base = {
              providerSessionId: state.providerSessionId,
              daemonSessionId: state.daemonSessionId,
              inputChunksObserved: state.inputChunksObserved,
              inputBytesObserved: state.inputBytesObserved,
              inputFramesSent: state.inputFramesSent,
              eofSent: state.eofSent,
              daemonBatchesObserved: state.daemonBatchesObserved,
              daemonWireEventsObserved: state.daemonWireEventsObserved,
              outputBytesWritten: state.outputBytesWritten,
              terminated: state.terminated,
              failed: state.failed,
            };
            return state.failureReason === undefined
              ? base
              : { ...base, failureReason: state.failureReason };
          }),
        };
        return Option.some(session);
      },
    );

    return ClaudeIngestionMirror.of({ daemonPid: poold.daemonPid, openClaudeSession });
  }),
);
