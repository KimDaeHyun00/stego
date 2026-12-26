import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import {
  isKnownTextAppendExtension,
  makeProviderTextDeltaCoalescer,
  type ProviderTextDeltaUpdate,
} from "./ProviderTextDeltaCoalescer.ts";

describe("ProviderTextDeltaCoalescer", () => {
  it.effect(
    "emits the first chunk on the leading edge and coalesces in-window chunks on the trailing edge",
    () =>
      Effect.gen(function* () {
        const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
        const coalescer = yield* makeProviderTextDeltaCoalescer({
          flushIntervalMs: 50,
          emit: (update) => Ref.update(updates, (current) => [...current, update]),
        });

        // Leading edge: emitted on the next fiber tick without waiting for the 50ms window.
        yield* coalescer.append({ turnId: "turn-1", itemId: "item-1", delta: "Hello" });
        yield* Effect.yieldNow;
        assert.deepEqual(yield* Ref.get(updates), [
          { turnId: "turn-1", itemId: "item-1", text: "Hello", completed: false },
        ]);

        // In-window chunks: merged until the trailing edge expires.
        yield* TestClock.adjust("10 millis");
        yield* coalescer.append({ turnId: "turn-1", itemId: "item-1", delta: " " });
        yield* TestClock.adjust("15 millis");
        yield* coalescer.append({ turnId: "turn-1", itemId: "item-1", delta: "world" });
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(updates)).length, 1);

        yield* TestClock.adjust("25 millis");
        yield* Effect.yieldNow;
        assert.deepEqual(yield* Ref.get(updates), [
          { turnId: "turn-1", itemId: "item-1", text: "Hello", completed: false },
          { turnId: "turn-1", itemId: "item-1", text: "Hello world", completed: false },
        ]);

        // After an idle gap >= flushIntervalMs, the next chunk uses the leading edge again.
        yield* TestClock.adjust("60 millis");
        yield* coalescer.append({ turnId: "turn-1", itemId: "item-1", delta: "!" });
        yield* Effect.yieldNow;
        assert.deepEqual(yield* Ref.get(updates), [
          { turnId: "turn-1", itemId: "item-1", text: "Hello", completed: false },
          { turnId: "turn-1", itemId: "item-1", text: "Hello world", completed: false },
          { turnId: "turn-1", itemId: "item-1", text: "Hello world!", completed: false },
        ]);
      }),
  );

  it.effect(
    "emits a new stream's first chunk immediately even while another stream is in-window",
    () =>
      Effect.gen(function* () {
        const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
        const coalescer = yield* makeProviderTextDeltaCoalescer({
          flushIntervalMs: 50,
          emit: (update) => Ref.update(updates, (current) => [...current, update]),
        });

        yield* coalescer.append({ turnId: "turn-1", itemId: "item-a", delta: "A1" });
        yield* Effect.yieldNow;
        yield* TestClock.adjust("10 millis");
        yield* coalescer.append({ turnId: "turn-1", itemId: "item-a", delta: "A2" });
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(updates)).length, 1);

        // Brand-new stream arrives mid-window -> triggers immediate leading flush.
        yield* coalescer.append({ turnId: "turn-1", itemId: "item-b", delta: "B1" });
        yield* Effect.yieldNow;
        assert.deepEqual(yield* Ref.get(updates), [
          { turnId: "turn-1", itemId: "item-a", text: "A1", completed: false },
          { turnId: "turn-1", itemId: "item-a", text: "A1A2", completed: false },
          { turnId: "turn-1", itemId: "item-b", text: "B1", completed: false },
        ]);
      }),
  );

  it.effect(
    "keeps synchronous append-then-complete and flushTurn free of duplicate emissions",
    () =>
      Effect.gen(function* () {
        const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
        const coalescer = yield* makeProviderTextDeltaCoalescer({
          flushIntervalMs: 50,
          emit: (update) => Ref.update(updates, (current) => [...current, update]),
        });

        yield* coalescer.append({ turnId: "turn-1", itemId: "msg-1", delta: "part1" });
        yield* coalescer.append({ turnId: "turn-1", itemId: "msg-1", delta: "-part2" });
        const final1 = yield* coalescer.complete({ turnId: "turn-1", itemId: "msg-1" });
        yield* coalescer.append({ turnId: "turn-1", itemId: "msg-2", delta: "keep" });
        yield* coalescer.append({ turnId: "turn-1", itemId: "msg-3", delta: "drop" });
        yield* coalescer.flushTurn("turn-1", (itemId) => itemId === "msg-3");

        assert.equal(final1, "part1-part2");
        assert.deepEqual(yield* Ref.get(updates), [
          { turnId: "turn-1", itemId: "msg-1", text: "part1-part2", completed: true },
          { turnId: "turn-1", itemId: "msg-2", text: "keep", completed: true },
          { turnId: "turn-1", itemId: "msg-3", text: "", completed: true, discarded: true },
        ]);

        yield* Effect.yieldNow;
        yield* TestClock.adjust("100 millis");
        yield* Effect.yieldNow;
        assert.equal((yield* Ref.get(updates)).length, 3);
      }),
  );

  it.effect("tracks active append provenance hints and releases them on completion", () =>
    Effect.gen(function* () {
      const emitted: Array<string> = [];
      const coalescer = yield* makeProviderTextDeltaCoalescer({
        flushIntervalMs: 50,
        emit: (update) =>
          Effect.sync(() => {
            emitted.push(update.text);
          }),
      });

      yield* coalescer.ingestIncrement({ turnId: "turn-1", itemId: "item-1", delta: "alpha" });
      yield* coalescer.ingestIncrement({ turnId: "turn-1", itemId: "item-1", delta: "-beta" });
      yield* coalescer.ingestIncrement({ turnId: "turn-1", itemId: "item-1", delta: "-gamma" });

      assert.deepEqual(emitted, ["alpha", "alpha-beta", "alpha-beta-gamma"]);
      assert.equal(isKnownTextAppendExtension(emitted[0]!, emitted[1]!), true);
      assert.equal(isKnownTextAppendExtension(emitted[0]!, emitted[2]!), true);
      assert.equal(isKnownTextAppendExtension("axpha", emitted[2]!), false);

      yield* coalescer.complete({ turnId: "turn-1", itemId: "item-1" });
      assert.equal(isKnownTextAppendExtension(emitted[0]!, emitted[2]!), false);
    }),
  );

  it.effect("handles large bursts of deltas with mutable Map buffering", () =>
    Effect.gen(function* () {
      const updates = yield* Ref.make<ReadonlyArray<ProviderTextDeltaUpdate>>([]);
      const coalescer = yield* makeProviderTextDeltaCoalescer({
        flushIntervalMs: 50,
        emit: (update) => Ref.update(updates, (current) => [...current, update]),
      });

      yield* coalescer.append({ turnId: "turn-1", itemId: "bulk", delta: "0" });
      yield* Effect.yieldNow;
      for (let index = 1; index < 1_000; index += 1) {
        yield* coalescer.append({ turnId: "turn-1", itemId: "bulk", delta: `,${index}` });
      }
      yield* TestClock.adjust("50 millis");
      yield* Effect.yieldNow;

      const recorded = yield* Ref.get(updates);
      assert.equal(recorded.length, 2);
      assert.equal(recorded[0]!.text, "0");
      assert.equal(
        recorded[1]!.text,
        Array.from({ length: 1_000 }, (_, index) => String(index)).join(","),
      );
    }),
  );
});
