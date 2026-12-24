import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

export interface ProviderTextDeltaUpdate {
  readonly turnId: string;
  readonly itemId: string;
  readonly text: string;
  readonly completed: boolean;
  readonly discarded?: true;
}

export interface ProviderTextDeltaCoalescer {
  readonly append: (input: {
    readonly turnId: string;
    readonly itemId: string;
    readonly delta: string;
  }) => Effect.Effect<void>;
  /**
   * Apply one already-coalesced daemon increment and emit its reconstructed
   * cumulative snapshot immediately. Completion and turn flushing intentionally
   * share the same buffer as legacy appends.
   */
  readonly ingestIncrement: (input: {
    readonly turnId: string;
    readonly itemId: string;
    readonly delta: string;
  }) => Effect.Effect<void>;
  readonly complete: (input: {
    readonly turnId: string;
    readonly itemId: string;
    readonly finalText?: string;
    readonly emitEmpty?: boolean;
  }) => Effect.Effect<string>;
  readonly flushTurn: (
    turnId: string,
    discardItem?: (itemId: string) => boolean,
  ) => Effect.Effect<void>;
}

interface BufferedProviderText {
  readonly turnId: string;
  readonly itemId: string;
  text: string;
  readonly pendingChunks: Array<string>;
  readonly appendChain: Array<string>;
  dirty: boolean;
}

const MAX_APPEND_HINT_CHAIN_LENGTH = 16;
const activeAppendHintChains = new Set<Array<string>>();

/**
 * In-memory provenance check for active append-only text streams.
 * Returns true only when `nextText` was produced strictly by appending to `previousText`
 * inside an active coalescer buffer, letting `ThreadStream` skip O(N) prefix scans with
 * zero false positives and zero retained strings once a stream completes.
 */
export function isKnownTextAppendExtension(previousText: string, nextText: string): boolean {
  if (activeAppendHintChains.size === 0) {
    return false;
  }
  const prevLen = previousText.length;
  const nextLen = nextText.length;
  if (prevLen === 0 || nextLen <= prevLen) {
    return false;
  }
  const nextFirst = nextText.charCodeAt(0);
  const nextLast = nextText.charCodeAt(nextLen - 1);
  const prevFirst = previousText.charCodeAt(0);
  const prevLast = previousText.charCodeAt(prevLen - 1);

  for (const chain of activeAppendHintChains) {
    let nextIndex = -1;
    for (let index = chain.length - 1; index >= 0; index -= 1) {
      const candidate = chain[index]!;
      if (
        candidate.length === nextLen &&
        candidate.charCodeAt(0) === nextFirst &&
        candidate.charCodeAt(nextLen - 1) === nextLast &&
        candidate === nextText
      ) {
        nextIndex = index;
        break;
      }
    }
    if (nextIndex <= 0) {
      continue;
    }
    for (let index = nextIndex - 1; index >= 0; index -= 1) {
      const earlier = chain[index]!;
      if (
        earlier.length === prevLen &&
        earlier.charCodeAt(0) === prevFirst &&
        earlier.charCodeAt(prevLen - 1) === prevLast &&
        earlier === previousText
      ) {
        return true;
      }
    }
  }
  return false;
}

function recordAppendHint(entry: BufferedProviderText, previousText: string, nextText: string) {
  const { appendChain } = entry;
  if (appendChain.length === 0 && previousText.length > 0) {
    appendChain.push(previousText);
  }
  if (appendChain.length === 0 || appendChain[appendChain.length - 1] !== nextText) {
    appendChain.push(nextText);
    if (appendChain.length > MAX_APPEND_HINT_CHAIN_LENGTH) {
      appendChain.shift();
    }
  }
  activeAppendHintChains.add(appendChain);
}

function clearAppendHint(entry: BufferedProviderText) {
  activeAppendHintChains.delete(entry.appendChain);
  entry.appendChain.length = 0;
}

function materializeEntryText(entry: BufferedProviderText): string {
  const { pendingChunks } = entry;
  if (pendingChunks.length === 0) {
    return entry.text;
  }
  const previousText = entry.text;
  const suffix = pendingChunks.length === 1 ? pendingChunks[0]! : pendingChunks.join("");
  pendingChunks.length = 0;
  const nextText = previousText.length === 0 ? suffix : `${previousText}${suffix}`;
  entry.text = nextText;
  recordAppendHint(entry, previousText, nextText);
  return nextText;
}

function providerTextBufferKey(turnId: string, itemId: string): string {
  return `${turnId}\u0000${itemId}`;
}

export const makeProviderTextDeltaCoalescer = Effect.fn("makeProviderTextDeltaCoalescer")(
  function* (input: {
    readonly flushIntervalMs: number;
    readonly emit: (update: ProviderTextDeltaUpdate) => Effect.Effect<void>;
  }): Effect.fn.Return<ProviderTextDeltaCoalescer, never, Scope.Scope> {
    const flushIntervalMs = Math.max(1, input.flushIntervalMs);
    const buffered = new Map<string, BufferedProviderText>();
    const flushLock = yield* Semaphore.make(1);
    const coalescerScope = yield* Effect.scope;

    let lastFlushedAt: number | undefined;
    let scheduledMode: "none" | "leading" | "trailing" = "none";
    let scheduledFiber: Fiber.Fiber<void, never> | null = null;
    let scheduleGeneration = 0;

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const entry of buffered.values()) {
          clearAppendHint(entry);
        }
        buffered.clear();
      }),
    );

    const detachScheduledFiberLocked = (): Fiber.Fiber<void, never> | null => {
      const fiber = scheduledFiber;
      scheduledFiber = null;
      scheduledMode = "none";
      scheduleGeneration += 1;
      return fiber;
    };

    const appendToBufferLocked = (
      turnId: string,
      itemId: string,
      delta: string,
    ): { readonly isNewStream: boolean } => {
      const key = providerTextBufferKey(turnId, itemId);
      const existing = buffered.get(key);
      if (existing === undefined) {
        buffered.set(key, {
          turnId,
          itemId,
          text: "",
          pendingChunks: [delta],
          appendChain: [],
          dirty: true,
        });
        return { isNewStream: true };
      }
      existing.pendingChunks.push(delta);
      existing.dirty = true;
      return { isNewStream: false };
    };

    // Hot-path flush drain; avoid per-batch span creation.
    const drainLocked = Effect.fnUntraced(function* (options: {
      readonly predicate: (message: BufferedProviderText) => boolean;
      readonly completed: boolean;
      readonly onlyDirty: boolean;
      readonly recordFlushTime: boolean;
      readonly discardItem?: (itemId: string) => boolean;
    }) {
      const updates: Array<ProviderTextDeltaUpdate> = [];
      const matchedKeys: Array<string> = [];
      const matchedEntries: Array<BufferedProviderText> = [];
      for (const [key, message] of buffered) {
        if (!options.predicate(message) || (options.onlyDirty && !message.dirty)) {
          continue;
        }
        const discarded = options.discardItem?.(message.itemId) === true;
        const text = discarded ? "" : materializeEntryText(message);
        updates.push({
          turnId: message.turnId,
          itemId: message.itemId,
          text,
          completed: options.completed,
          ...(discarded ? { discarded: true as const } : {}),
        });
        matchedKeys.push(key);
        matchedEntries.push(message);
      }
      if (updates.length === 0) {
        return;
      }
      if (options.recordFlushTime) {
        lastFlushedAt = yield* Clock.currentTimeMillis;
      }
      for (let index = 0; index < updates.length; index += 1) {
        yield* input.emit(updates[index]!);
      }
      for (let index = 0; index < matchedKeys.length; index += 1) {
        const entry = matchedEntries[index]!;
        if (options.completed) {
          clearAppendHint(entry);
          buffered.delete(matchedKeys[index]!);
        } else {
          entry.dirty = false;
        }
      }
    });

    const flushScheduledDirty = (generation: number) =>
      flushLock
        .withPermit(
          Effect.suspend(() => {
            if (generation !== scheduleGeneration) {
              return Effect.void;
            }
            scheduledMode = "none";
            scheduledFiber = null;
            return drainLocked({
              predicate: () => true,
              completed: false,
              onlyDirty: true,
              recordFlushTime: true,
            });
          }),
        )
        .pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (generation === scheduleGeneration) {
                scheduledMode = "none";
                scheduledFiber = null;
              }
            }),
          ),
        );

    const ingestIncrement: ProviderTextDeltaCoalescer["ingestIncrement"] = ({
      turnId,
      itemId,
      delta,
    }) =>
      delta.length === 0
        ? Effect.void
        : Effect.uninterruptible(
            Effect.gen(function* () {
              const fiberToCancel = yield* flushLock.withPermit(
                Effect.gen(function* () {
                  const detached = detachScheduledFiberLocked();
                  appendToBufferLocked(turnId, itemId, delta);
                  yield* drainLocked({
                    predicate: () => true,
                    completed: false,
                    onlyDirty: true,
                    recordFlushTime: true,
                  });
                  return detached;
                }),
              );
              if (fiberToCancel !== null) {
                yield* Fiber.interrupt(fiberToCancel);
              }
            }),
          );

    const appendLegacy: ProviderTextDeltaCoalescer["append"] = ({ turnId, itemId, delta }) =>
      delta.length === 0
        ? Effect.void
        : Effect.uninterruptible(
            Effect.gen(function* () {
              const plan = yield* flushLock.withPermit(
                Effect.gen(function* () {
                  const { isNewStream } = appendToBufferLocked(turnId, itemId, delta);
                  const now = yield* Clock.currentTimeMillis;
                  const elapsed =
                    lastFlushedAt === undefined ? flushIntervalMs : now - lastFlushedAt;
                  const shouldFlushLeading = isNewStream || elapsed >= flushIntervalMs;

                  if (shouldFlushLeading) {
                    if (scheduledMode === "leading") {
                      return null;
                    }
                    const fiberToCancel =
                      scheduledMode === "trailing" ? detachScheduledFiberLocked() : null;
                    const generation = ++scheduleGeneration;
                    scheduledMode = "leading";
                    const fiber = yield* flushScheduledDirty(generation).pipe(
                      Effect.interruptible,
                      Effect.forkIn(coalescerScope),
                    );
                    if (generation === scheduleGeneration && scheduledMode === "leading") {
                      scheduledFiber = fiber;
                    }
                    return fiberToCancel;
                  }

                  if (scheduledMode !== "none") {
                    return null;
                  }
                  const remainingMs = Math.max(1, flushIntervalMs - elapsed);
                  const generation = ++scheduleGeneration;
                  scheduledMode = "trailing";
                  const fiber = yield* Effect.sleep(Duration.millis(remainingMs)).pipe(
                    Effect.andThen(flushScheduledDirty(generation)),
                    Effect.interruptible,
                    Effect.forkIn(coalescerScope),
                  );
                  if (generation === scheduleGeneration && scheduledMode === "trailing") {
                    scheduledFiber = fiber;
                  }
                  return null;
                }),
              );
              if (plan !== null) {
                yield* Fiber.interrupt(plan);
              }
            }),
          );

    const complete: ProviderTextDeltaCoalescer["complete"] = Effect.fn(
      "ProviderTextDeltaCoalescer.complete",
    )(function* ({ turnId, itemId, finalText, emitEmpty = true }) {
      const { text, fiberToCancel } = yield* flushLock.withPermit(
        Effect.gen(function* () {
          const key = providerTextBufferKey(turnId, itemId);
          const existing = buffered.get(key);
          const resolvedText =
            finalText !== undefined
              ? finalText
              : existing !== undefined
                ? materializeEntryText(existing)
                : "";
          if (emitEmpty || resolvedText.length > 0) {
            yield* input.emit({ turnId, itemId, text: resolvedText, completed: true });
          }
          if (existing !== undefined) {
            clearAppendHint(existing);
            buffered.delete(key);
          }
          const detached = buffered.size === 0 ? detachScheduledFiberLocked() : null;
          return { text: resolvedText, fiberToCancel: detached };
        }),
      );
      if (fiberToCancel !== null) {
        yield* Fiber.interrupt(fiberToCancel);
      }
      return text;
    });

    const flushTurn: ProviderTextDeltaCoalescer["flushTurn"] = Effect.fn(
      "ProviderTextDeltaCoalescer.flushTurn",
    )(function* (turnId, discardItem) {
      const fiberToCancel = yield* flushLock.withPermit(
        Effect.gen(function* () {
          yield* drainLocked({
            predicate: (message) => message.turnId === turnId,
            completed: true,
            onlyDirty: false,
            recordFlushTime: false,
            ...(discardItem ? { discardItem } : {}),
          });
          return buffered.size === 0 ? detachScheduledFiberLocked() : null;
        }),
      );
      if (fiberToCancel !== null) {
        yield* Fiber.interrupt(fiberToCancel);
      }
    });

    return {
      append: appendLegacy,
      ingestIncrement,
      complete,
      flushTurn,
    };
  },
);
