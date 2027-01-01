import * as WorktreeBranchSync from "./WorktreeBranchSync.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as OrchestrationCommandReceipts from "../persistence/OrchestrationCommandReceipts.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as McpAppRequests from "../mcpApps/McpAppRequests.ts";
import * as McpSignInNotices from "../mcp/McpSignInNotices.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as CheckpointCaptureService from "./CheckpointCaptureService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CommandPolicy from "./CommandPolicy.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as EventStore from "./EventStore.ts";
import * as IdAllocator from "@stego-dev/provider-core/server/IdAllocator";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@stego-dev/provider-core/server/ProviderContinuationRequests";
import * as ProviderContinuationService from "./ProviderContinuationService.ts";
import * as ThreadTitleRegenerationService from "./ThreadTitleRegenerationService.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as SharedStdioMcpPool from "../mcp/SharedStdioMcpPool.ts";
import * as MemoryPressureTrimmer from "./MemoryPressureTrimmer.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as ProviderRuntimeRecoveryService from "./ProviderRuntimeRecoveryService.ts";
import * as ProviderSwitchService from "./ProviderSwitchService.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import { layerThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ResourceCleanupService from "./ResourceCleanupService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as ThreadIssueService from "./ThreadIssueService.ts";
import * as ThreadImportService from "./ThreadImportService.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";
import * as ThreadForkService from "./ThreadForkService.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as BotDispatcher from "../bots/BotDispatcher.ts";
import * as BotKnowledge from "../bots/BotKnowledge.ts";
import * as BotTaskInputs from "../bots/BotTaskInputs.ts";
import * as LiveSwarmService from "../swarm/LiveSwarmService.ts";
import * as LiveSwarmStore from "../swarm/LiveSwarmStore.ts";
import * as BotChangeEvents from "../bots/BotChangeEvents.ts";
import * as CompletionReceipts from "../harness/CompletionReceipts.ts";
import * as PlanArtifacts from "../harness/PlanArtifacts.ts";
import * as BotService from "../bots/BotService.ts";
import * as BotRoutineService from "../bots/BotRoutineService.ts";
import * as BotLookAroundService from "../bots/BotLookAroundService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as FeedbackStore from "../feedback/FeedbackStore.ts";
import * as ProjectMemoryService from "../memory/ProjectMemoryService.ts";
import * as AppliedWorkRules from "../workRules/AppliedWorkRules.ts";
import * as WorkRules from "../workRules/WorkRules.ts";
import * as WorkLinks from "../workRecord/WorkLinks.ts";
import * as SuggestedReplies from "../suggestedReply/SuggestedReplies.ts";
import * as WorkLog from "../workRecord/WorkLog.ts";
import * as WorkNotes from "../workRecord/WorkNotes.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import { isCodexSharedAppServerPrewarmer } from "./Adapters/CodexAdapterV2.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";

export const layerEventInfrastructure = Layer.mergeAll(
  OrchestrationEventStore.layer,
  OrchestrationCommandReceipts.layer,
);

const layerWorkspaceFoldersProvided = WorkspaceFolders.layer.pipe(
  Layer.provide(Layer.mergeAll(ProjectStore.layer, TaskFolderStore.layer, GitVcsDriver.layer)),
);

const layerRuntimePolicyProvided = RuntimePolicy.layerFromProjectStore.pipe(
  Layer.provide(layerWorkspaceFoldersProvided),
  Layer.provide(ProjectStore.layer),
);

const layerEventStoreProvided = EventStore.layerFromOrchestrationEventStore.pipe(
  Layer.provide(layerEventInfrastructure),
);
const layerCommandReceiptStoreProvided = CommandReceiptStore.layerFromApplicationReceipts.pipe(
  Layer.provide(layerEventInfrastructure),
);

const layerStores = Layer.mergeAll(
  layerEventInfrastructure,
  layerEventStoreProvided,
  ProjectionStore.layer,
  ProjectStore.layer,
  layerCommandReceiptStoreProvided,
  EffectOutbox.layer,
  TurnItemPositionStore.layer,
);

// The server provides this same layer to thread subscriptions; memoized, they share one registry.
export const layerEventSink = EventSink.layerFromStores.pipe(
  Layer.provide(Layer.merge(layerStores, ThreadViewers.layer)),
);
const layerProjectionMaintenanceProvided = ProjectionMaintenance.layer.pipe(
  Layer.provide(layerStores),
);
const layerLegacyV1ThreadImporterProvided = LegacyV1ThreadImporter.layer.pipe(
  Layer.provide(layerEventSink),
);

export const layerProjectService = ProjectService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectStore.layer,
      ProjectionStore.layer,
      layerEventSink,
      IdAllocator.layer,
      layerLegacyV1ThreadImporterProvided,
    ),
  ),
);

const layerProviderEventIngestorProvided = ProviderEventIngestor.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
      ThreadCommandExecutor.layer,
      GitVcsDriver.layer,
    ),
  ),
);

const layerCheckpointServiceProvided = CheckpointService.layer.pipe(
  Layer.provide(Layer.merge(IdAllocator.layer, layerWorkspaceFoldersProvided)),
);
const layerContextHandoffServiceProvided = ContextHandoffService.layer.pipe(
  Layer.provide(IdAllocator.layer),
);

const layerProviderSwitchServiceProvided = ProviderSwitchService.layer.pipe(
  Layer.provide(ProviderAdapterRegistry.layerFromProviderInstanceRegistry),
);

const layerCommandOutputHubProvided = CommandOutputHub.layer.pipe(
  Layer.provide(Layer.merge(layerEventSink, ProjectionStore.layer)),
);

const layerProviderSessionManagerProvided = ProviderSessionManager.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCommandOutputHubProvided,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
      layerEventSink,
      IdAllocator.layer,
      layerProviderEventIngestorProvided,
      LiveSwarmStore.layer,
      ProjectionStore.layer,
      ProviderInstallationGate.layer,
      ThreadCommandExecutor.layer,
    ),
  ),
);

interface MemoryPressureBeforeTrimEntry {
  readonly name: string;
  readonly run: NonNullable<MemoryPressureTrimmer.MemoryPressureTrimmerOptions["onBeforeTrim"]>;
}

const composeMemoryPressureBeforeTrimHooks = (
  hooks: ReadonlyArray<MemoryPressureBeforeTrimEntry>,
): NonNullable<MemoryPressureTrimmer.MemoryPressureTrimmerOptions["onBeforeTrim"]> =>
  Effect.fn("RuntimeLayer.memoryPressureBeforeTrim")(function* (input) {
    for (const hook of hooks) {
      yield* Effect.suspend(() => hook.run(input)).pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) =>
            Effect.logWarning("orchestration-v2.memory-pressure-trimmer.before-hook-failed", {
              hook: hook.name,
              reason: input.reason,
              cause,
            }),
        ),
      );
    }
  });

const layerProjectMemoryServiceProvided = ProjectMemoryService.layer;
const layerAppliedWorkRulesProvided = AppliedWorkRules.layer.pipe(Layer.provide(WorkRules.layer));

// Central memory-pressure trim hub: drains SQLite caches, project memory LRU, prewarmed Codex,
// and inactive terminal histories before GC. Subsystems above runtime attach via registerBeforeTrimHook.
const layerMemoryPressureTrimmerProvided = Layer.unwrap(
  Effect.gen(function* () {
    const hooks: Array<MemoryPressureBeforeTrimEntry> = [];
    const sqlOption = yield* Effect.serviceOption(SqlClient.SqlClient);
    if (Option.isSome(sqlOption)) {
      const sql = sqlOption.value;
      hooks.push({
        name: "sqlite",
        run: ({ aggressive }) =>
          NodeSqliteClient.shrinkMemory({ aggressive }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ),
      });
    }
    const projectMemoryOption = yield* Effect.serviceOption(
      ProjectMemoryService.ProjectMemoryService,
    );
    if (Option.isSome(projectMemoryOption)) {
      const projectMemory = projectMemoryOption.value;
      hooks.push({
        name: "project-memory",
        run: () => projectMemory.trimCache,
      });
    }
    const pool = yield* Effect.serviceOption(SharedStdioMcpPool.SharedStdioMcpPool);
    if (Option.isSome(pool)) {
      hooks.push({ name: "shared-stdio-mcp", run: () => pool.value.trimIdle });
    }
    const terminalManagerOption = yield* Effect.serviceOption(TerminalManager.TerminalManager);
    const reapIdle = Option.getOrUndefined(terminalManagerOption)?.reapIdlePtys;
    if (reapIdle !== undefined) {
      hooks.push({
        name: "idle-terminals",
        run: ({ aggressive }) =>
          aggressive ? reapIdle({ minIdleMs: 5 * 60_000 }).pipe(Effect.asVoid) : Effect.void,
      });
    }
    if (
      Option.isSome(terminalManagerOption) &&
      terminalManagerOption.value.trimInactiveHistory !== undefined
    ) {
      const trimInactiveHistory = terminalManagerOption.value.trimInactiveHistory;
      hooks.push({
        name: "terminal-manager",
        run: () => trimInactiveHistory(),
      });
    }
    const adapterRegistryOption = yield* Effect.serviceOption(
      ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    );
    if (Option.isSome(adapterRegistryOption)) {
      const adapterRegistry = adapterRegistryOption.value;
      hooks.push({
        name: "codex-prewarm",
        run: ({ aggressive }) =>
          aggressive
            ? adapterRegistry.list().pipe(
                Effect.flatMap((instanceIds) =>
                  Effect.forEach(
                    instanceIds,
                    (instanceId) =>
                      adapterRegistry.get(instanceId).pipe(
                        Effect.flatMap((adapter) =>
                          isCodexSharedAppServerPrewarmer(adapter)
                            ? adapter.releasePrewarmedAppServer()
                            : Effect.void,
                        ),
                        Effect.ignore,
                      ),
                    { discard: true },
                  ),
                ),
                Effect.ignore,
              )
            : Effect.void,
      });
    }
    return MemoryPressureTrimmer.layerWithOptions({
      onBeforeTrim: composeMemoryPressureBeforeTrimHooks(hooks),
    });
  }),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      layerProviderSessionManagerProvided,
      layerProjectMemoryServiceProvided,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
    ),
  ),
);

const layerProviderAuthServiceProvided = ProviderAuthService.layer.pipe(
  Layer.provide(Layer.merge(ProjectionStore.layer, layerProviderSessionManagerProvided)),
);

const layerRunExecutionServiceProvided = RunExecutionService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      McpAppModelContext.layer,
      PreviewAgentActivity.layer,
      layerCheckpointServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      layerProviderEventIngestorProvided,
      TurnItemPositionStore.layer,
      ThreadCommandExecutor.layer,
    ),
  ),
);

const layerProviderTurnStartServiceProvided = ProviderTurnStartService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerContextHandoffServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      BotTaskInputs.layer,
      layerAppliedWorkRulesProvided,
      layerProjectMemoryServiceProvided,
      ProjectionStore.layer,
      layerProviderSessionManagerProvided,
      layerProviderAuthServiceProvided,
      layerRunExecutionServiceProvided,
      layerRuntimePolicyProvided,
      TurnItemPositionStore.layer,
      layerThreadWorktreeRestore,
    ),
  ),
);

const layerProviderTurnControlServiceProvided = ProviderTurnControlService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerEventSink,
      McpAppModelContext.layer,
      ProjectionStore.layer,
      layerProviderSessionManagerProvided,
    ),
  ),
);
const layerRuntimeRequestServiceProvided = RuntimeRequestService.layer.pipe(
  Layer.provide(Layer.merge(ProjectionStore.layer, layerProviderSessionManagerProvided)),
);
const layerCheckpointRollbackServiceProvided = CheckpointRollbackService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectStore.layer,
      layerCheckpointServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
      layerProviderSessionManagerProvided,
      ThreadCommandExecutor.layer,
      layerRuntimePolicyProvided,
    ),
  ),
);
const layerCheckpointCaptureServiceProvided = CheckpointCaptureService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCheckpointServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
      ThreadCommandExecutor.layer,
    ),
  ),
);
const layerRunFinalizationServiceProvided = RunFinalizationService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCheckpointCaptureServiceProvided,
      ProjectionStore.layer,
      layerProjectMemoryServiceProvided,
    ),
  ),
);

const layerOrchestratorProvided = Orchestrator.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCheckpointServiceProvided,
      CommandPolicy.layer,
      layerStores,
      layerEventSink,
      layerCommandReceiptStoreProvided,
      layerContextHandoffServiceProvided,
      IdAllocator.layer,
      ProjectStore.layer,
      TaskFolderStore.layer,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
      // Reuse the continuation worker's layer reference so memoization shares one request queue.
      ProviderContinuationRequests.layer,
      layerProviderEventIngestorProvided,
      layerRuntimePolicyProvided,
      layerProviderSessionManagerProvided,
      layerProviderSwitchServiceProvided,
      layerRunExecutionServiceProvided,
      ThreadForkService.layer,
    ),
  ),
);

// One scanner serves the wizard's scan and imports, so imports can reuse its candidates.
const layerAgentSessionScannerProvided = AgentSessionScanner.layer.pipe(
  Layer.provide(ProviderSessionRuntime.layer),
);
const layerAgentSessionImporterProvided = AgentSessionImporter.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerAgentSessionScannerProvided,
      layerProjectService,
      layerOrchestratorProvided,
      layerEventSink,
      IdAllocator.layer,
      ProviderSessionRuntime.layer,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
      ThreadCommandExecutor.layer,
      layerProjectionMaintenanceProvided,
    ),
  ),
);

const layerThreadManagementProvided = ThreadManagementService.layerWithLegacyImporter.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerOrchestratorProvided,
      layerLegacyV1ThreadImporterProvided,
      layerCommandReceiptStoreProvided,
      layerProviderSessionManagerProvided,
      layerThreadWorktreeRestore,
    ),
  ),
);
export const layerProjectSetupScriptRunner = ProjectSetupScriptRunner.layer.pipe(
  Layer.provide(layerProjectService),
  // Whether a thread came from a linked environment, which skips setup.
  Layer.provide(ProjectionStore.layer),
);
const layerManagedProjectFoldersProvided = ManagedProjectFolders.layer.pipe(
  Layer.provide(layerProjectService),
);
const layerThreadLaunchProvided = ThreadLaunchService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerProjectSetupScriptRunner,
      layerManagedProjectFoldersProvided,
      layerThreadManagementProvided,
      layerCommandReceiptStoreProvided,
      layerEventSink,
      ProjectionStore.layer,
      IdAllocator.layer,
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);
const layerThreadImportProvided = ThreadImportService.layer.pipe(
  Layer.provide(Layer.merge(layerEventSink, layerThreadManagementProvided)),
);
const layerUsageLimitRecoveryProvided = UsageLimitRecoveryWorker.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProjectionStore.layer,
      layerThreadManagementProvided,
      layerOrchestratorProvided,
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
      BotTaskInputs.layer,
    ),
  ),
);
const layerWorkflowsProvided = WorkflowRuntime.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadLaunchProvided,
      layerThreadManagementProvided,
      layerUsageLimitRecoveryProvided,
      ThreadIssueService.layer.pipe(Layer.provide(layerOrchestratorProvided)),
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
  // Layers memoize by reference, so these are the links Settings and agents use.
  Layer.provide(PeerMcpClient.layer.pipe(Layer.provideMerge(PeerLinks.layer))),
);
const layerSecretRequestsProvided = SecretRequests.layer.pipe(
  Layer.provide(layerThreadManagementProvided),
);
// Cards are shown from /mcp and answered over WebSocket; one instance serializes both.
const layerFeedbackStoreProvided = FeedbackStore.layer.pipe(
  Layer.provide(layerThreadManagementProvided),
);
const layerScheduledTaskProvided = ScheduledTaskService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadLaunchProvided,
      layerThreadManagementProvided,
      layerManagedProjectFoldersProvided,
      layerSecretRequestsProvided,
    ),
  ),
);
const layerBotKnowledgeProvided = BotKnowledge.layer.pipe(Layer.provide(BotChangeEvents.layer));
const layerBotDispatcherProvided = BotDispatcher.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerBotKnowledgeProvided,
      layerUsageLimitRecoveryProvided,
      layerThreadLaunchProvided,
      layerThreadManagementProvided,
      CompletionReceipts.layer,
      PlanArtifacts.layer,
      BotTaskInputs.layer,
      BotChangeEvents.layer,
      LiveSwarmStore.layer,
      layerAppliedWorkRulesProvided,
    ),
  ),
);
const layerBotServiceProvided = BotService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerManagedProjectFoldersProvided,
      layerBotDispatcherProvided,
      layerBotKnowledgeProvided,
      BotChangeEvents.layer,
    ),
  ),
);
const layerBotRoutinesProvided = BotRoutineService.layer.pipe(
  Layer.provide(Layer.mergeAll(layerBotServiceProvided, BotChangeEvents.layer)),
);
const layerBotLookAroundProvided = BotLookAroundService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerBotServiceProvided,
      layerBotKnowledgeProvided,
      BotChangeEvents.layer,
      layerAppliedWorkRulesProvided,
      layerThreadLaunchProvided,
      layerThreadManagementProvided,
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);
const layerLiveSwarmProvided = LiveSwarmService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerBotServiceProvided,
      layerBotKnowledgeProvided,
      layerAppliedWorkRulesProvided,
      BotTaskInputs.layer,
      LiveSwarmStore.layer,
      layerThreadLaunchProvided,
      layerThreadManagementProvided,
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);
const layerThreadWorkspaceServiceProvided = ThreadWorkspaceService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerManagedProjectFoldersProvided,
      layerThreadManagementProvided,
      layerScheduledTaskProvided,
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);
const layerProviderContinuationWorkerProvided = ProviderContinuationService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      ProviderContinuationRequests.layer,
      layerThreadManagementProvided,
      IdAllocator.layer,
    ),
  ),
);
const layerThreadTitleRegenerationProvided = ThreadTitleRegenerationService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadManagementProvided,
      ProjectStore.layer,
      TextGeneration.layer.pipe(Layer.provide(ProviderInstallationGate.layer)),
    ),
  ),
);
const layerEffectExecutorProvided = EffectWorker.layerExecutor.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerRunFinalizationServiceProvided,
      layerCheckpointRollbackServiceProvided,
      layerProviderSessionManagerProvided,
      layerProviderTurnControlServiceProvided,
      layerProviderTurnStartServiceProvided,
      layerRuntimeRequestServiceProvided,
      layerThreadTitleRegenerationProvided,
      layerThreadManagementProvided,
      ProjectionStore.layer,
      layerProjectionMaintenanceProvided,
    ),
  ),
);
const layerEffectWorkerProvided = EffectWorker.layer.pipe(
  Layer.provide(Layer.merge(layerStores, layerEffectExecutorProvided)),
);
const layerProviderRuntimeRecoveryProvided = ProviderRuntimeRecoveryService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerEffectWorkerProvided,
      layerStores,
      layerEventSink,
      IdAllocator.layer,
      ProjectionStore.layer,
    ),
  ),
);

const layerMcpAppRequestsProvided = McpAppRequests.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      McpAppModelContext.layer,
      layerOrchestratorProvided,
      layerThreadManagementProvided,
      layerProviderSessionManagerProvided,
    ),
  ),
);

const layerMcpSignInProvided = McpSignIn.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadManagementProvided,
      layerProviderSessionManagerProvided,
      ProjectionStore.layer,
      McpSignInNotices.layer.pipe(
        Layer.provide(Layer.mergeAll(ProjectionStore.layer, layerEventSink, IdAllocator.layer)),
      ),
    ),
  ),
);

export const layer = Layer.mergeAll(
  layerCommandOutputHubProvided,
  layerOrchestratorProvided,
  layerMcpAppRequestsProvided,
  layerMcpSignInProvided,
  layerThreadManagementProvided,
  layerEffectWorkerProvided,
  layerProviderSessionManagerProvided,
  layerProviderAuthServiceProvided,
  layerProviderRuntimeRecoveryProvided,
  layerProjectionMaintenanceProvided,
  layerLegacyV1ThreadImporterProvided,
);

export const layerProduction = Layer.mergeAll(
  WorktreeBranchSync.layer.pipe(
    Layer.provide(Layer.merge(layerThreadManagementProvided, ProjectionStore.layer)),
  ),
  layer,
  layerManagedProjectFoldersProvided,
  layerThreadLaunchProvided,
  layerThreadImportProvided,
  layerScheduledTaskProvided,
  layerBotDispatcherProvided,
  layerBotServiceProvided,
  layerBotRoutinesProvided,
  layerBotLookAroundProvided,
  LiveSwarmStore.layer,
  layerLiveSwarmProvided,
  WorkRules.layer,
  Layer.merge(
    WorkLinks.layer,
    WorkLog.layer.pipe(
      Layer.provide(Layer.mergeAll(layerEventSink, BotChangeEvents.layer, LiveSwarmStore.layer)),
    ),
  ).pipe(Layer.provide(WorkNotes.layer)),
  SuggestedReplies.layer,
  layerWorkflowsProvided,
  layerThreadWorkspaceServiceProvided,
  layerSecretRequestsProvided,
  layerFeedbackStoreProvided,
  GuestShareService.layer.pipe(
    Layer.provide(Layer.merge(layerOrchestratorProvided, layerCommandOutputHubProvided)),
  ),
  layerUsageLimitRecoveryProvided,
  layerProviderContinuationWorkerProvided,
  layerProjectMemoryServiceProvided,
  layerMemoryPressureTrimmerProvided,
  layerAgentSessionScannerProvided,
  layerAgentSessionImporterProvided,
  // Terminal launch restores through it, so turn start still runs setup.
  layerThreadWorktreeRestore,
  EffectOutbox.layerPruneWorker.pipe(Layer.provide(EffectOutbox.layer)),
).pipe(
  Layer.provide(ResourceCleanupService.layer.pipe(Layer.provide(layerScheduledTaskProvided))),
  Layer.provideMerge(layerProjectService),
  Layer.provide(Scheduler.layer),
  Layer.provideMerge(layerEventInfrastructure),
);
