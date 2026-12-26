import { describe, expect, it } from "@effect/vitest";
import {
  AUTO_COMPACT_WINDOW_OPTION_ID,
  DEFAULT_SERVER_SETTINGS,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
} from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ProjectMemoryService from "../memory/ProjectMemoryService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AutoCompactService from "./AutoCompactService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);

describe("AutoCompactService", () => {
  it.effect("records a pre-compaction project memory snapshot before dispatching /compact", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("auto-compact-thread");
      const runId = RunId.make("run-1");
      const messageId = MessageId.make("message-1");
      const nodeId = NodeId.make("root-node");
      const instanceId = ProviderInstanceId.make("antigravity");
      const providerThreadId = ProviderThreadId.make("provider-thread-1");
      const modelSelection = {
        instanceId,
        model: "gemini-4-neon",
        options: [{ id: AUTO_COMPACT_WINDOW_OPTION_ID, value: "200000" }],
      };

      const run = {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed" as const,
        requestedAt: at(-60_000),
        startedAt: at(-60_000),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      };

      const projection: OrchestrationV2ThreadProjection = {
        thread: {
          id: threadId,
          projectId: ProjectId.make("project:auto-compact"),
          title: "Auto compact thread",
          createdBy: "user",
          creationSource: "web",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: providerThreadId,
          lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
          forkedFrom: null,
          createdAt: at(-60_000),
          updatedAt: at(),
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: at(),
          deletedAt: null,
        },
        runs: [run],
        messages: [
          {
            id: messageId,
            threadId,
            runId,
            nodeId,
            role: "user",
            text: "Refactor memory layer",
            attachments: [],
            streaming: false,
            createdBy: "user",
            creationSource: "web",
            createdAt: at(-60_000),
            updatedAt: at(-60_000),
          },
        ],
        providerThreads: [
          {
            id: providerThreadId,
            driver: ProviderDriverKind.make("antigravity"),
            providerInstanceId: instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: nodeId,
            nativeThreadRef: null,
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            pendingBackgroundTasks: [],
            createdAt: at(-60_000),
            updatedAt: at(),
          },
        ],
        providerTurns: [
          {
            id: ProviderTurnId.make("provider-turn-1"),
            providerThreadId,
            nodeId,
            runAttemptId: null,
            nativeTurnRef: null,
            ordinal: 1,
            status: "completed",
            startedAt: at(-60_000),
            completedAt: at(),
            tokenUsage: {
              usedTokens: 220_000,
              maxTokens: 1_000_000,
              updatedAt: DateTime.formatIso(at()),
            },
          },
        ],
        runtimeRequests: [],
        turnItems: [],
        contextTransfers: [],
        attempts: [],
        nodes: [],
        subagents: [],
        providerSessions: [],
        plans: [],
        checkpointScopes: [],
        checkpoints: [],
        contextHandoffs: [],
        visibleTurnItems: [],
        updatedAt: at(),
      };

      const events: Array<string> = [];
      const dispatched = yield* Deferred.make<void>();
      const dependencies = Layer.mergeAll(
        Layer.mock(Orchestrator.OrchestratorV2)({
          streamDomainEvents: Stream.make({
            id: EventId.make("completed-auto-compact"),
            type: "run.updated" as const,
            threadId,
            runId,
            occurredAt: at(),
            payload: run,
          }),
          dispatch: (command) =>
            Effect.sync(() => {
              events.push(`dispatch:${command.commandId}`);
            }).pipe(
              Effect.andThen(Deferred.succeed(dispatched, undefined)),
              Effect.as({ sequence: 1, storedEvents: [] }),
            ),
        }),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getThread: () => Effect.succeed(projection.thread),
          getThreadRecords: () => Effect.succeed(projection),
        }),
        Layer.mock(ServerSettings.ServerSettingsService)({
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            providerInstances: {
              ...DEFAULT_SERVER_SETTINGS.providerInstances,
              [instanceId]: {
                id: instanceId,
                driver: ProviderDriverKind.make("antigravity"),
                label: "Antigravity",
                config: { enabled: true, autoCompactWindow: "200000" },
              },
            },
          }),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed([
            {
              instanceId,
              slashCommands: [{ name: "compact" }],
            } as never,
          ]),
        }),
        Layer.mock(ProjectMemoryService.ProjectMemoryService)({
          recordPreCompactionSnapshot: (input) =>
            Effect.sync(() => {
              events.push(`snapshot:${input.trigger}:${input.usedTokens}`);
              return Option.none();
            }),
        }),
      );

      yield* Effect.gen(function* () {
        const service = yield* AutoCompactService.make;
        yield* service.start();
        yield* Deferred.await(dispatched);
      }).pipe(Effect.provide(dependencies));

      expect(events).toEqual([
        "snapshot:auto_compaction:220000",
        "dispatch:server:auto-compact:auto-compact-thread:run-1",
      ]);
    }),
  );
});
