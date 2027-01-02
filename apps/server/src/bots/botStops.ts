// Nobody presses Force stop for a bot, so this does it where its Stop got no answer.
import type {
  OrchestrationV2ForceStopThreadInput,
  OrchestrationV2TurnItem,
  RunId,
  ThreadId,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";

// The adapters take 10 seconds without an answer for none, and say so on the Stop's own record.
// This comes after them, for a Stop that has not even reached the AI by then.
const STOP_ANSWER_MS = 11_000;

type StopRequest = Extract<OrchestrationV2TurnItem, { readonly type: "run_interrupt_request" }>;

/** A run that is tried again keeps its id, and its Stop reads as cancelled from then on. */
const isStop = (item: OrchestrationV2TurnItem): item is StopRequest =>
  item.type === "run_interrupt_request" && item.status !== "cancelled";

/**
 * Ends by force what goes on after a bot was stopped. In a code chat the user decides that, but all
 * other work of a bot waits behind the turn that goes on. A helper's thread carries the bot too and
 * gets a Stop of its own.
 */
export const watchBotStops = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const stops = yield* FiberSet.make();

  const endByForce = (run: OrchestrationV2ForceStopThreadInput) =>
    threads.forceStopThread(run).pipe(
      Effect.tap(({ outcome }) =>
        Effect.logWarning("bot work that did not answer Stop was ended by force", {
          ...run,
          outcome,
        }),
      ),
      // Another turn has begun, so the stopped one is over.
      Effect.catchIf(
        ({ reason }) => reason === "superseded",
        () => Effect.void,
      ),
      Effect.retry({ times: 3, schedule: Schedule.spaced("5 seconds") }),
    );

  const afterStop = Effect.fn("watchBotStops.afterStop")(
    function* (threadId: ThreadId, runId: RunId, stop: StopRequest) {
      const shell = yield* threads.getThreadShell(threadId);
      if (shell?.botId === undefined) return;
      // Without an answer only a command in the background may be left, with the turn itself over.
      if (stop.unresponsiveAt === undefined) {
        yield* Effect.sleep(STOP_ANSWER_MS);
        const { runs, turnItems } = yield* threads.getThreadRecords(
          threadId,
          ["runs", "turnItems"],
          {
            runIds: [runId],
            turnItemRunId: runId,
            turnItemTypes: ["run_interrupt_request"],
          },
        );
        if (!runs.some(ThreadManagementService.isActiveRun) || !turnItems.some(isStop)) return;
      }
      yield* endByForce({ threadId, runId });
    },
    (effect, threadId, runId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("bot work that did not answer Stop goes on", {
            threadId,
            runId,
            cause,
          }),
        ),
      ),
  );

  yield* forkParked(
    Stream.runForEach(threads.streamDomainEvents, (event) =>
      event.type === "turn-item.updated" && isStop(event.payload) && event.payload.runId !== null
        ? FiberSet.run(stops, afterStop(event.threadId, event.payload.runId, event.payload))
        : Effect.void,
    ),
  );
});
