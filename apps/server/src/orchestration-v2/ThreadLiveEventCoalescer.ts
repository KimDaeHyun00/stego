import type { OrchestrationV2ThreadStreamItem } from "@stego-dev/contracts";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import {
  LiveStreamBufferError,
  makeLiveStreamBudget,
  type RetainedLiveItem,
} from "./LiveStreamBudget.ts";

const COALESCE_WINDOW = Duration.millis(50);
const MAX_PENDING_UPDATES = 512;

type ThreadLiveEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>;
export type ThreadLiveInput = ThreadLiveEvent | { readonly kind: "synchronized" };

function coalescibleUpdateKey(input: ThreadLiveEvent): string | null {
  const { event } = input;
  if (event.type === "message.updated") {
    return event.payload.role === "assistant" && event.payload.streaming
      ? `${event.threadId}\u0000${event.runId ?? ""}\u0000message.updated\u0000${event.payload.id}`
      : null;
  }
  if (event.type !== "turn-item.updated" || event.payload.status !== "running") return null;
  switch (event.payload.type) {
    case "assistant_message":
    case "reasoning":
      if (!event.payload.streaming) return null;
      break;
    case "command_execution":
    case "file_change":
    case "file_search":
    case "web_search":
    case "dynamic_tool":
      break;
    default:
      return null;
  }
  return `${event.threadId}\u0000${event.runId ?? ""}\u0000turn-item.updated\u0000${event.payload.type}\u0000${event.payload.id}`;
}

// These events replace whole entities. Keep each survivor at its original
// position/sequence so a resume cursor cannot skip an unrelated earlier update.
export function coalesceLiveUpdatedEvents(
  events: ReadonlyArray<ThreadLiveEvent>,
): ReadonlyArray<ThreadLiveEvent> {
  if (events.length <= 1) return events;
  let latestUpdates: Map<string, number> | undefined;
  let superseded: Set<number> | undefined;
  let pendingKeys: Map<ThreadLiveEvent["event"]["type"], string> | undefined;

  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    const key = coalescibleUpdateKey(event);
    if (key === null) {
      latestUpdates?.clear();
      pendingKeys?.clear();
      continue;
    }
    latestUpdates ??= new Map<string, number>();
    pendingKeys ??= new Map<ThreadLiveEvent["event"]["type"], string>();
    // Both entity families use insertion order; partial timelines also reject
    // unseen items below their watermark. Keep identity switches within each
    // family, while allowing paired message/item updates to coalesce.
    const pendingKey = pendingKeys.get(event.event.type);
    if (pendingKey !== undefined && pendingKey !== key) latestUpdates.clear();
    pendingKeys.set(event.event.type, key);
    const previous = latestUpdates.get(key);
    if (previous !== undefined) {
      superseded ??= new Set<number>();
      superseded.add(previous);
    }
    latestUpdates.set(key, index);
  }
  if (superseded === undefined) return events;
  const out: Array<ThreadLiveEvent> = [];
  for (let index = 0; index < events.length; index += 1) {
    if (!superseded.has(index)) out.push(events[index]!);
  }
  return out;
}

function coalesceOfferBatch(
  inputs: ReadonlyArray<ThreadLiveInput>,
): ReadonlyArray<{ readonly input: ThreadLiveInput; readonly key: string | null }> | null {
  if (inputs.length <= 1) return null;
  let latestUpdates: Map<string, number> | undefined;
  let superseded: Set<number> | undefined;
  let pendingKeys: Map<ThreadLiveEvent["event"]["type"], string> | undefined;
  const keys = new Array<string | null>(inputs.length);

  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index]!;
    const key = input.kind === "event" ? coalescibleUpdateKey(input) : null;
    keys[index] = key;
    if (input.kind !== "event" || key === null) {
      latestUpdates?.clear();
      pendingKeys?.clear();
      continue;
    }
    latestUpdates ??= new Map<string, number>();
    pendingKeys ??= new Map<ThreadLiveEvent["event"]["type"], string>();
    const pendingKey = pendingKeys.get(input.event.type);
    if (pendingKey !== undefined && pendingKey !== key) latestUpdates.clear();
    pendingKeys.set(input.event.type, key);
    const previous = latestUpdates.get(key);
    if (previous !== undefined) {
      superseded ??= new Set<number>();
      superseded.add(previous);
    }
    latestUpdates.set(key, index);
  }

  const out: Array<{ readonly input: ThreadLiveInput; readonly key: string | null }> = [];
  for (let index = 0; index < inputs.length; index += 1) {
    if (superseded === undefined || !superseded.has(index)) {
      out.push({ input: inputs[index]!, key: keys[index]! });
    }
  }
  return out;
}

export const makeThreadLiveEventCoalescer = Effect.fn(
  "ThreadLiveEventCoalescer.makeThreadLiveEventCoalescer",
)(function* <E = never>(options?: {
  readonly maxItems?: number;
  readonly maxSerializedBytes?: number;
}) {
  const coalescerScope = yield* Effect.scope;
  const budget = yield* makeLiveStreamBudget(options);
  const cleanupComplete = yield* Deferred.make<void>();
  const output = yield* Queue.unbounded<
    RetainedLiveItem<ThreadLiveInput>,
    E | LiveStreamBufferError | Cause.Done
  >();
  const mutex = yield* Semaphore.make(1);
  const pendingUpdates = new Set<RetainedLiveItem<ThreadLiveEvent>>();
  const latestUpdates = new Map<string, RetainedLiveItem<ThreadLiveEvent>>();
  const pendingKeys = new Map<ThreadLiveEvent["event"]["type"], string>();
  let windowGeneration = 0;
  let windowFiber: Fiber.Fiber<void, never> | null = null;
  let closed = false;

  // cancelWindow/flushPending/offerAll run per live event or batch; sub-ms spans here would flood the rotating trace.
  const cancelWindow = Effect.fnUntraced(function* () {
    const fiber = windowFiber;
    if (!fiber) {
      return;
    }
    windowFiber = null;
    yield* Fiber.interrupt(fiber);
  });

  const flushPending = Effect.fnUntraced(function* () {
    const size = pendingUpdates.size;
    if (size === 0) {
      return;
    }
    if (size === 1) {
      const only = pendingUpdates.values().next().value!;
      pendingUpdates.clear();
      latestUpdates.clear();
      pendingKeys.clear();
      yield* Queue.offer(output, only);
      return;
    }
    const items = Array.from(pendingUpdates);
    pendingUpdates.clear();
    latestUpdates.clear();
    pendingKeys.clear();
    yield* Queue.offerAll(output, items);
  }, Effect.uninterruptible);

  const flushWindow = (generation: number) =>
    Effect.sleep(COALESCE_WINDOW).pipe(
      Effect.andThen(
        mutex.withPermits(1)(
          Effect.suspend(() => (generation === windowGeneration ? flushPending() : Effect.void)),
        ),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (generation === windowGeneration) {
            windowFiber = null;
          }
        }),
      ),
    );

  const offerOneLocked = Effect.fnUntraced(function* (
    input: ThreadLiveInput,
    precomputedKey?: string | null,
  ) {
    yield* budget.check;
    const startsWindow = pendingUpdates.size === 0;
    const key =
      precomputedKey !== undefined
        ? precomputedKey
        : input.kind === "event"
          ? coalescibleUpdateKey(input)
          : null;
    if (input.kind === "event" && key !== null) {
      const pendingKey = pendingKeys.get(input.event.type);
      if (pendingKey !== undefined && pendingKey !== key) latestUpdates.clear();
      pendingKeys.set(input.event.type, key);
      const previous = latestUpdates.get(key);
      if (previous === undefined) {
        yield* budget.retain(input).pipe(
          Effect.tap((item) =>
            Effect.sync(() => {
              pendingUpdates.add(item);
              latestUpdates.set(key, item);
            }),
          ),
          Effect.uninterruptible,
        );
      } else {
        yield* budget.replace([previous], [input]).pipe(
          Effect.tap(([item]) =>
            Effect.sync(() => {
              pendingUpdates.delete(previous);
              pendingUpdates.add(item!);
              latestUpdates.set(key, item!);
            }),
          ),
          Effect.uninterruptible,
        );
      }
      if (startsWindow) {
        const generation = ++windowGeneration;
        windowFiber = yield* Effect.forkIn(flushWindow(generation), coalescerScope);
      }
      if (pendingUpdates.size >= MAX_PENDING_UPDATES) {
        yield* cancelWindow();
        windowGeneration += 1;
        yield* flushPending();
      }
      return;
    }

    if (input.kind === "event") {
      yield* budget.retain(input).pipe(
        Effect.tap((item) => Effect.sync(() => pendingUpdates.add(item))),
        Effect.uninterruptible,
      );
    }
    yield* cancelWindow();
    windowGeneration += 1;
    yield* flushPending();
    if (input.kind === "synchronized") {
      yield* budget.retain({ kind: "synchronized" as const }).pipe(
        Effect.flatMap((marker) => Queue.offer(output, marker)),
        Effect.uninterruptible,
      );
    }
  });

  // Keep each source batch together so a synchronization marker cannot pass
  // events already pulled from PubSub but still being coalesced.
  const offerAll = Effect.fnUntraced(function* (inputs: ReadonlyArray<ThreadLiveInput>) {
    if (inputs.length === 0) return;
    if (inputs.length === 1) {
      yield* mutex.withPermits(1)(offerOneLocked(inputs[0]!));
      return;
    }
    const reduced = coalesceOfferBatch(inputs)!;
    yield* mutex.withPermits(1)(
      Effect.gen(function* () {
        for (let index = 0; index < reduced.length; index += 1) {
          const entry = reduced[index]!;
          yield* offerOneLocked(entry.input, entry.key);
        }
      }),
    );
  });

  const offer = Effect.fnUntraced(function* (input: ThreadLiveInput) {
    yield* mutex.withPermits(1)(offerOneLocked(input));
  });

  const close = (cause?: Cause.Cause<E | LiveStreamBufferError>) =>
    mutex.withPermits(1)(
      Effect.gen(function* () {
        if (closed) {
          return;
        }
        closed = true;
        windowGeneration += 1;
        yield* cancelWindow();
        budget.release(pendingUpdates);
        pendingUpdates.clear();
        latestUpdates.clear();
        pendingKeys.clear();
        budget.release(yield* Queue.clear(output).pipe(Effect.orElseSucceed(() => [])));
        if (cause) {
          yield* Queue.failCause(output, cause);
        }
        yield* Queue.shutdown(output);
        yield* Deferred.succeed(cleanupComplete, undefined);
      }),
    );

  yield* Effect.addFinalizer(() => close());
  yield* budget.failed.pipe(
    Effect.catchTags({ LiveStreamBufferError: (error) => close(Cause.fail(error)) }),
    Effect.forkScoped,
  );

  return {
    offer,
    close,
    end: mutex.withPermits(1)(
      Effect.gen(function* () {
        yield* cancelWindow();
        windowGeneration += 1;
        yield* flushPending();
        yield* Queue.end(output);
      }),
    ),
    offerAll,
    stream: budget.deliver(Stream.fromQueue(output)),
    failed: budget.failed,
    closed: Deferred.await(cleanupComplete),
    usage: budget.usage,
  } as const;
});

export const coalesceThreadLiveStream = <E, R>(source: Stream.Stream<ThreadLiveEvent, E, R>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const coalescer = yield* makeThreadLiveEventCoalescer<E>();
      yield* source.pipe(
        Stream.runForEachArray(coalescer.offerAll),
        Effect.andThen(coalescer.end),
        Effect.raceFirst(coalescer.failed),
        Effect.exit,
        Effect.flatMap((exit) =>
          Exit.isFailure(exit) ? coalescer.close(exit.cause) : Effect.void,
        ),
        Effect.forkScoped({ startImmediately: true }),
      );
      return coalescer.stream;
    }),
  );
