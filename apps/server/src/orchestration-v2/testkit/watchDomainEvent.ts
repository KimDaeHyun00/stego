import type { OrchestrationV2DomainEvent } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import * as EventSink from "../EventSink.ts";

/**
 * Forks a wait for the first matching domain event from now on. Call it before causing the event.
 *
 * Reads the cursor before forking. A forked `streamDomainEvents` reads it once its fiber runs:
 * an event committed before that is never seen, and the wait hangs until the test times out.
 */
export const watchDomainEvent = Effect.fnUntraced(function* (
  predicate: (event: OrchestrationV2DomainEvent) => boolean,
) {
  const eventSink = yield* EventSink.EventSinkV2;
  const afterSequence = yield* eventSink.latestSequence();
  return yield* eventSink.stream({ afterSequence }).pipe(
    Stream.map((stored) => stored.event),
    Stream.filter(predicate),
    Stream.take(1),
    Stream.runDrain,
    Effect.forkScoped,
  );
});
