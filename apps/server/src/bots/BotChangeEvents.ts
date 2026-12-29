import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

/**
 * Invalidation pulse for writes to the bots tables, shared because BotService and the dispatcher
 * both write them and layering keeps them apart. The pulse is stateless — the database is the
 * state — so a merged or redundant pulse costs one reread, never a stale frame.
 */
export interface BotChangeEventsShape {
  readonly notify: Effect.Effect<void>;
  /** For a change to tasks that had ended already. A reader that skips those starts over. */
  readonly notifyHistory: Effect.Effect<void>;
  /** How often that happened. */
  readonly historyRevision: Effect.Effect<number>;
  readonly subscribe: Effect.Effect<Stream.Stream<void>, never, Scope.Scope>;
}

export class BotChangeEvents extends Context.Service<BotChangeEvents, BotChangeEventsShape>()(
  "stego/bots/BotChangeEvents",
) {}

export const layer: Layer.Layer<BotChangeEvents> = Layer.effect(
  BotChangeEvents,
  Effect.gen(function* () {
    const pubsub = yield* PubSub.sliding<void>(1);
    const notify = PubSub.publish(pubsub, undefined).pipe(Effect.asVoid);
    let historyRevision = 0;
    return BotChangeEvents.of({
      notify,
      notifyHistory: Effect.suspend(() => {
        historyRevision += 1;
        return notify;
      }),
      historyRevision: Effect.sync(() => historyRevision),
      subscribe: Effect.map(PubSub.subscribe(pubsub), Stream.fromSubscription),
    });
  }),
);
