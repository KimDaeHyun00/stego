import {
  CommandId,
  IDLE_COMPACTION_TEXT,
  MessageId,
  resolveEffectiveAutoCompactWindow,
  resolveProjectProviderInstanceEnabled,
  type RunId,
  type ThreadId,
} from "@stego-dev/contracts";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ProjectMemoryService from "../memory/ProjectMemoryService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { evaluateAutoCompactAfterRun, type AutoCompactHistoryGuard } from "./AutoCompact.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Watches completed turns across all providers (and bot threads) and dispatches a standard
 * `/compact` turn when usage exceeds the configured `autoCompactWindow` limit.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const projectMemory = yield* Effect.serviceOption(ProjectMemoryService.ProjectMemoryService);
  const lastTriggeredByThread = new Map<ThreadId, AutoCompactHistoryGuard>();

  const compactIfOverLimit = Effect.fn("AutoCompactService.compactIfOverLimit")(
    function* (threadId: ThreadId, completedRunId: RunId) {
      const current = yield* settings.getSettings;
      const thread = yield* projections.getThread(threadId);
      const effectiveLimit = resolveEffectiveAutoCompactWindow(
        thread.modelSelection,
        current,
        thread.providerInstanceId,
      );
      if (typeof effectiveLimit !== "number") return;
      if (
        !resolveProjectProviderInstanceEnabled(current, thread.projectId, thread.providerInstanceId)
      ) {
        return;
      }

      const providers = yield* providerRegistry.getProviders;
      const provider = providers.find(
        (candidate) => candidate.instanceId === thread.providerInstanceId,
      );
      const supportsCompact =
        provider?.slashCommands.some((command) => command.name === "compact") ?? false;
      if (!supportsCompact) return;

      const activeProviderThreadIds =
        thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
      const records = yield* projections.getThreadRecords(
        threadId,
        [
          "runs",
          "messages",
          "providerThreads",
          "providerTurns",
          "runtimeRequests",
          "turnItems",
          "contextTransfers",
        ],
        {
          messageRunIds: [completedRunId],
          turnItemStatuses: ["pending", "running", "waiting"],
          runStatuses: ["preparing", "starting", "running", "rolled_back"],
          includeLatestRun: true,
          providerThreadIds: activeProviderThreadIds,
          providerTurnThreadIds: activeProviderThreadIds,
          latestProviderTurnUsageOnly: true,
          runtimeRequestStatuses: ["pending"],
          contextTransferStatuses: ["pending"],
        },
      );

      const priorGuard = lastTriggeredByThread.get(threadId) ?? null;
      const decision = evaluateAutoCompactAfterRun(records, effectiveLimit, priorGuard);
      if (decision === null) {
        if (
          priorGuard !== null &&
          records.thread.activeProviderThreadId === priorGuard.providerThreadId
        ) {
          const currentTokens =
            records.providerTurns[0]?.tokenUsage?.usedTokens ??
            records.providerThreads[0]?.contextUsage?.usedTokens;
          if (currentTokens !== undefined && currentTokens < effectiveLimit) {
            lastTriggeredByThread.delete(threadId);
          }
        }
        return;
      }
      if (decision.runId !== completedRunId) return;

      lastTriggeredByThread.set(threadId, {
        providerThreadId: decision.providerThreadId,
        lastTriggeredAtTokens: decision.usedTokens,
      });

      if (Option.isSome(projectMemory)) {
        const runTurnItems = yield* projections
          .getThreadRecords(threadId, ["turnItems"], { turnItemRunIds: [decision.runId] })
          .pipe(
            Effect.map((result) => result.turnItems),
            Effect.orElseSucceed(() => records.turnItems),
          );
        yield* projectMemory.value
          .recordPreCompactionSnapshot({
            projectId: records.thread.projectId,
            threadId,
            runId: decision.runId,
            trigger: "auto_compaction",
            threadTitle: records.thread.title,
            messages: records.messages,
            turnItems: runTurnItems,
            usedTokens: decision.usedTokens,
          })
          .pipe(
            Effect.timeoutOption(Duration.millis(500)),
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.logWarning("pre-compaction project memory snapshot skipped", {
                  threadId,
                  runId: decision.runId,
                  cause,
                }),
            ),
            Effect.asVoid,
          );
      }

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:auto-compact:${threadId}:${decision.runId}`),
        messageId: MessageId.make(`auto-compact:${threadId}:${decision.runId}`),
        threadId,
        text: IDLE_COMPACTION_TEXT,
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "start_immediately" },
      });
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) => Effect.logWarning("auto compaction skipped", { threadId, cause })),
      ),
  );

  const start = Effect.fn("AutoCompactService.start")(function* () {
    const workers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        event.type === "run.updated" && event.payload.status === "completed"
          ? FiberMap.run(
              workers,
              event.threadId,
              compactIfOverLimit(event.threadId, event.payload.id),
            )
          : Effect.void,
      ),
    );
  });

  return { start };
});
