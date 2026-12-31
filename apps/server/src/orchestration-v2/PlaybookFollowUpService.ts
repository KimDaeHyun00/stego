import {
  CommandId,
  MessageId,
  PLAYBOOK_FOLLOW_UP_SUMMARY,
  resolveProjectProviderInstanceEnabled,
  type RunId,
  type ThreadId,
} from "@stego-dev/contracts";
import { isUsableProvider } from "@stego-dev/shared/workRules";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import {
  codeChangeOf,
  FOLLOW_UP_MESSAGE_PREFIX,
  followUpRunIds,
  playbookFollowUp,
  threadTakesFollowUp,
} from "./PlaybookFollowUp.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/** An automatic `/compact`, a queued message or the user's next one goes first. */
const FOLLOW_UP_DELAY = Duration.seconds(2);
// A request that went through more runs than this is left alone.
const MAX_REQUEST_RUNS = 20;

/**
 * Compares the record of a finished request with the playbook and, when a step is certainly
 * missing, sends the agent back once. The same for every provider: it reads only what Stego
 * recorded, and asks no model.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;

  const followUp = Effect.fn("PlaybookFollowUpService.followUp")(
    function* (threadId: ThreadId, completedRunId: RunId) {
      yield* Effect.sleep(FOLLOW_UP_DELAY);
      const current = yield* settings.getSettings;
      if (!current.playbook) return;
      const thread = yield* projections.getThread(threadId);
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      if (
        !threadTakesFollowUp(thread, nowMs) ||
        !resolveProjectProviderInstanceEnabled(current, thread.projectId, thread.providerInstanceId)
      )
        return;
      const runIds = followUpRunIds(
        yield* projections.getThreadRecords(
          threadId,
          [
            "runs",
            "messages",
            "providerThreads",
            "runtimeRequests",
            "turnItems",
            "contextTransfers",
          ],
          {
            latestRunLimit: MAX_REQUEST_RUNS,
            runStatuses: ["preparing", "queued", "starting", "running", "waiting"],
            messageRoles: ["user"],
            // A run can hold several messages the user steered into it.
            recentMessageLimit: 3 * MAX_REQUEST_RUNS,
            providerThreadIds:
              thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId],
            runtimeRequestStatuses: ["pending"],
            turnItemStatuses: ["pending", "running", "waiting"],
            contextTransferStatuses: ["pending"],
          },
        ),
        completedRunId,
        nowMs,
      );
      if (runIds === null) return;
      // Stop and the end of a run can cross.
      for (const runId of runIds)
        if (yield* projections.hasRunInterruptRequest(threadId, runId)) return;
      const itemsOf = (filter: ProjectionStore.ProjectionRecordFilter) =>
        projections
          .getThreadRecords(threadId, ["turnItems"], { turnItemRunIds: runIds, ...filter })
          .pipe(Effect.map(({ turnItems }) => turnItems));
      const change = codeChangeOf(yield* itemsOf({ turnItemTypes: ["file_change"] }));
      if (change === null) return;
      const providers = yield* providerRegistry.getProviders;
      const driver = providers.find(
        (provider) => provider.instanceId === thread.providerInstanceId,
      )?.driver;
      const text = playbookFollowUp({
        change,
        items: [
          ...(yield* itemsOf({ turnItemTypes: ["subagent", "assistant_message"] })),
          // A long run's commands are megabytes, and those before the last edit prove nothing.
          ...(yield* itemsOf({
            turnItemTypes: ["command_execution", "dynamic_tool"],
            turnItemsAfterOrdinal: change.lastEdit,
          })),
        ],
        otherProvider: providers.some(
          (provider) => provider.driver !== driver && isUsableProvider(provider),
        ),
      });
      if (text === null) return;
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:${FOLLOW_UP_MESSAGE_PREFIX}${completedRunId}`),
        messageId: MessageId.make(`${FOLLOW_UP_MESSAGE_PREFIX}${completedRunId}`),
        threadId,
        text,
        notification: {
          source: { kind: "system" },
          outcome: "updated",
          summary: PLAYBOOK_FOLLOW_UP_SUMMARY,
          detail: text,
        },
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        playbookFollowUpOf: completedRunId,
        dispatchMode: { type: "queue_after_active" },
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("playbook follow-up skipped", { threadId, cause }),
        ),
      ),
  );

  const start = Effect.fn("PlaybookFollowUpService.start")(function* () {
    // Keyed by thread: a newer completed run replaces the one still waiting.
    const workers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(workers, event.threadId, followUp(event.threadId, event.payload.id))
          : Effect.void,
      ),
    );
  });

  return { start };
});
