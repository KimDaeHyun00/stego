import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { AuthMcpClientAccess } from "./auth.ts";
import {
  ContextTransferId,
  EnvironmentId,
  GitRefName,
  IsoDateTime,
  MessageId,
  NodeId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  SecretRef,
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
} from "./baseSchemas.ts";
import {
  ScheduledTaskRunStatus,
  ScheduledTaskSchedule,
  ScheduledTaskUpsertSchedule,
} from "./scheduledTask.ts";
import { ProviderInteractionMode, ProviderRequestKind, RuntimeMode } from "./providerPolicy.ts";
import { PullRequestState } from "./pullRequest.ts";
import {
  ThreadLinkedPullRequest,
  ThreadPullRequestKey,
  ThreadPullRequestLinkSource,
} from "./threadPullRequest.ts";
import { secretRequestPageUrl } from "./secretRequest.ts";
import { hasOnlyPairedSurrogates } from "./threadMetadataMcp.ts";
import { LastThreadTitleRegeneration, ThreadTitleRegeneration } from "./threadTitle.ts";
import {
  OrchestrationV2Actor,
  OrchestrationV2CreationSource,
  OrchestrationV2DelegatedFrom,
  OrchestrationV2RunStatus,
  OrchestrationV2TurnItemStatus,
} from "./orchestrationV2.ts";
import { ProviderOptionSelection, ProviderOptionSelectionValue } from "./model.ts";
import { ModelSelection } from "./modelSelection.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { ProviderPoolId } from "./providerPool.ts";
import {
  BOT_SUGGESTION_ASK_MAX_LENGTH,
  BOT_SUGGESTION_TITLE_MAX_LENGTH,
  BOT_SUGGESTION_WHY_MAX_LENGTH,
  BOT_TEAM_MAX,
  BotFileKind,
  BotId,
  BotRoutineId,
  BotRoutineSchedule,
  BotSkillName,
  BotSuggestionId,
  BotTaskId,
  BotTaskStatus,
} from "./bot.ts";

const OrchestratorMcpPrompt = TrimmedNonEmptyString.check(Schema.isMaxLength(120_000));
const OrchestratorMcpTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
export const OrchestratorMcpClientRequestId = TrimmedNonEmptyString.check(Schema.isMaxLength(256))
  .check(
    Schema.makeFilter((value) =>
      hasOnlyPairedSurrogates(value)
        ? true
        : "clientRequestId must contain valid paired Unicode surrogates.",
    ),
  )
  .annotate({ description: "Reuse it to retry the same call. A new call gets a new key." });

// OpenCode 1.15 serializes nested MCP union objects as JSON strings; decode that form at the boundary.
const OrchestratorMcpScheduleFromJsonString = Schema.fromJsonString(
  ScheduledTaskUpsertSchedule,
).annotate({
  description: "JSON-text schedule. Prefer the object form.",
});

const OrchestratorMcpSchedule = Schema.Union([
  ScheduledTaskUpsertSchedule,
  OrchestratorMcpScheduleFromJsonString,
]).annotate({
  description:
    "Trigger: {type:'interval',everyMs}, {type:'fixed_time',timeOfDay,weekdays?}, {type:'once',runAt}, or {type:'webhook'}.",
});

const OrchestratorMcpTargetOptionsFromRecord = Schema.Record(
  Schema.String,
  ProviderOptionSelectionValue,
).pipe(
  Schema.decodeTo(
    Schema.Array(ProviderOptionSelection),
    SchemaTransformation.transformEffect({
      decode: (record) =>
        Effect.succeed(Object.entries(record).map(([id, value]) => ({ id, value }))),
      encode: (selections: ReadonlyArray<ProviderOptionSelection>) =>
        Effect.succeed(
          Object.fromEntries(selections.map((selection) => [selection.id, selection.value])),
        ),
    }),
  ),
);

export const OrchestratorMcpTargetOptions = Schema.Union([
  Schema.Array(ProviderOptionSelection),
  OrchestratorMcpTargetOptionsFromRecord,
]);
export type OrchestratorMcpTargetOptions = typeof OrchestratorMcpTargetOptions.Type;

export const OrchestratorMcpTarget = Schema.Struct({
  providerInstanceId: Schema.optional(
    ProviderInstanceId.annotate({
      description: "Provider instance id from `orchestrator_capabilities`.",
    }),
  ),
  driverKind: Schema.optional(
    ProviderDriverKind.annotate({
      description: "Prefer `providerInstanceId`.",
    }),
  ),
  poolId: Schema.optional(
    ProviderPoolId.annotate({
      description:
        "Pool id from `orchestrator_capabilities`: Stego picks the account and moves on at a limit.",
    }),
  ),
  model: Schema.optional(TrimmedNonEmptyString),
  options: Schema.optional(
    OrchestratorMcpTargetOptions.annotate({
      description:
        "Ids vary by provider; see `orchestrator_capabilities`. Given values override inherited. [] or {} clears.",
    }),
  ),
  environmentId: Schema.optional(
    EnvironmentId.annotate({
      description:
        "Linked environment to run in. Provider and model default to yours; others come from `orchestrator_capabilities` with this `environmentId`.",
    }),
  ),
  projectId: Schema.optional(
    ProjectId.annotate({
      description:
        "With `environmentId`: its project to run in. Default: the one with this project's repository.",
    }),
  ),
});
export type OrchestratorMcpTarget = typeof OrchestratorMcpTarget.Type;

export const OrchestratorMcpRuntimeMode = Schema.Union([Schema.Literal("inherit"), RuntimeMode]);
export type OrchestratorMcpRuntimeMode = typeof OrchestratorMcpRuntimeMode.Type;

export const OrchestratorMcpInteractionMode = Schema.Union([
  Schema.Literal("inherit"),
  ProviderInteractionMode,
]);
export type OrchestratorMcpInteractionMode = typeof OrchestratorMcpInteractionMode.Type;

export const OrchestratorMcpTaskRole = Schema.Literals([
  "implementation",
  "research",
  "review",
  "design",
  "test",
  "general",
]);
export type OrchestratorMcpTaskRole = typeof OrchestratorMcpTaskRole.Type;

export const OrchestratorMcpDelegatedTaskStatus = Schema.Literals([
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type OrchestratorMcpDelegatedTaskStatus = typeof OrchestratorMcpDelegatedTaskStatus.Type;

export const OrchestratorMcpTerminalDelegatedTaskStatus = Schema.Literals([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type OrchestratorMcpTerminalDelegatedTaskStatus =
  typeof OrchestratorMcpTerminalDelegatedTaskStatus.Type;

export const OrchestratorMcpDelegateTaskInput = Schema.Struct({
  task: OrchestratorMcpPrompt,
  // Some providers send the whole target object as JSON text.
  target: Schema.optional(
    Schema.Union([OrchestratorMcpTarget, Schema.fromJsonString(OrchestratorMcpTarget)]),
  ),
  title: Schema.optional(OrchestratorMcpTitle),
  role: Schema.optional(OrchestratorMcpTaskRole),
  isolation: Schema.optional(
    Schema.Literals(["shared", "worktree"]).annotate({
      description:
        "'shared' (default): parent checkout. 'worktree': new prepared checkout from the parent commit, for a separate checkout or PR per child. Uncommitted edits stay out.",
    }),
  ),
  mode: Schema.optional(
    Schema.Literals(["async", "wait"]).annotate({
      description:
        "Default 'async'. 'wait' only if this turn needs the result. A question or approval ends the wait.",
    }),
  ),
  timeoutMs: Schema.optional(Schema.Finite).annotate({
    description: "Mode 'wait' only. At most 45 s. A timeout does not cancel the child.",
  }),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
  runtimeMode: Schema.optional(
    OrchestratorMcpRuntimeMode.annotate({
      description:
        "Omit unless the user asks for a supervised child. Narrow modes pause for human approval, not read-only. Above yours is rejected.",
    }),
  ),
  interactionMode: Schema.optional(OrchestratorMcpInteractionMode),
});
export type OrchestratorMcpDelegateTaskInput = typeof OrchestratorMcpDelegateTaskInput.Type;

// Set only on results for still-running tasks whose completion will wake the parent.
export const ORCHESTRATOR_MCP_RUNNING_TASK_NEXT =
  "Completion wakes this thread. Do not wait on it or poll it. Continue other work, and end your turn when none is left.";
// A string, not a literal: linked environments on other versions send their own wording.
const OrchestratorMcpRunningTaskNext = Schema.String;

// Optional: linked environments on older versions omit it.
const OrchestratorMcpExecutedModel = Schema.NullOr(Schema.String).annotate({
  description:
    "Model the provider reported running, or null when unavailable. Can differ from the requested `model`.",
});

export const OrchestratorMcpDelegateTaskResult = Schema.Struct({
  taskId: NodeId,
  /** Null for a task that runs in a linked environment; see `remoteChild`. */
  childThreadId: Schema.NullOr(ThreadId),
  /** The linked environment and thread a remote task runs as. */
  remoteChild: Schema.optional(
    Schema.Struct({ environmentId: EnvironmentId, threadId: ThreadId, label: Schema.String }),
  ),
  link: Schema.optional(Schema.String),
  childRunId: Schema.NullOr(RunId),
  childNodeId: NodeId,
  status: OrchestratorMcpDelegatedTaskStatus.annotate({
    description:
      "starting means the child's provider has not started its turn yet, so no work has begun.",
  }),
  workState: Schema.Literals(["working", "waiting_for_children", "result_available"]),
  hasPendingChildRuns: Schema.Boolean,
  latestTerminalRunId: Schema.NullOr(RunId),
  latestTerminalStatus: Schema.NullOr(OrchestratorMcpTerminalDelegatedTaskStatus),
  latestTerminalSummary: Schema.NullOr(Schema.String),
  latestTerminalResultContextTransferId: Schema.NullOr(ContextTransferId),
  providerInstanceId: ProviderInstanceId,
  model: Schema.NullOr(Schema.String),
  executedModel: Schema.optional(OrchestratorMcpExecutedModel),
  options: Schema.optional(Schema.Array(ProviderOptionSelection)),
  summary: Schema.NullOr(Schema.String),
  resultContextTransferId: Schema.NullOr(ContextTransferId),
  hasPendingQuestion: Schema.Boolean.annotate({
    description:
      "A question blocks the child and ends a wait. Answer via `stego_pending_request` on `childThreadId`, or the user does.",
  }),
  pendingApproval: Schema.NullOr(
    Schema.Struct({ requestId: RuntimeRequestId, kind: ProviderRequestKind, runId: RunId }),
  ).annotate({
    description: "Oldest pending approval, or null. Ends a wait. Grants no approval rights.",
  }),
  waitTimedOut: Schema.Boolean.annotate({
    description: "True only on the timed-out wait call. The child keeps running.",
  }),
  next: Schema.optional(OrchestratorMcpRunningTaskNext),
});
export type OrchestratorMcpDelegateTaskResult = typeof OrchestratorMcpDelegateTaskResult.Type;

export const OrchestratorMcpTaskStatusInput = Schema.Struct({
  taskId: NodeId,
});
export type OrchestratorMcpTaskStatusInput = typeof OrchestratorMcpTaskStatusInput.Type;

export const OrchestratorMcpTaskCancelInput = Schema.Struct({
  taskId: NodeId,
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpTaskCancelInput = typeof OrchestratorMcpTaskCancelInput.Type;

export const OrchestratorMcpTaskCancelResult = Schema.Struct({
  taskId: NodeId,
  status: Schema.Literals(["cancel_requested", "completed", "failed", "cancelled", "interrupted"]),
});
export type OrchestratorMcpTaskCancelResult = typeof OrchestratorMcpTaskCancelResult.Type;

export const OrchestratorMcpCreateThreadRequest = Schema.Struct({
  prompt: Schema.optional(OrchestratorMcpPrompt),
  title: Schema.optional(OrchestratorMcpTitle),
  target: Schema.optional(OrchestratorMcpTarget),
  runtimeMode: Schema.optional(OrchestratorMcpRuntimeMode),
  interactionMode: Schema.optional(OrchestratorMcpInteractionMode),
});
export type OrchestratorMcpCreateThreadRequest = typeof OrchestratorMcpCreateThreadRequest.Type;

export const OrchestratorMcpCreateThreadsInput = Schema.Struct({
  threads: Schema.Array(OrchestratorMcpCreateThreadRequest).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(20),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpCreateThreadsInput = typeof OrchestratorMcpCreateThreadsInput.Type;

export const OrchestratorMcpCreatedThreadStatus = Schema.Union([
  Schema.Literal("idle"),
  Schema.Literal("preparing"),
  OrchestratorMcpDelegatedTaskStatus,
  Schema.Literal("rolled_back"),
]);
export type OrchestratorMcpCreatedThreadStatus = typeof OrchestratorMcpCreatedThreadStatus.Type;

export const OrchestratorMcpCreatedThread = Schema.Struct({
  threadId: ThreadId,
  link: Schema.optional(Schema.String),
  runId: Schema.NullOr(RunId),
  status: OrchestratorMcpCreatedThreadStatus,
  title: Schema.String,
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
});
export type OrchestratorMcpCreatedThread = typeof OrchestratorMcpCreatedThread.Type;

export const OrchestratorMcpCreateThreadsResult = Schema.Struct({
  threads: Schema.Array(OrchestratorMcpCreatedThread),
});
export type OrchestratorMcpCreateThreadsResult = typeof OrchestratorMcpCreateThreadsResult.Type;

export const OrchestratorMcpThreadStatus = Schema.Union([
  Schema.Literal("idle"),
  OrchestrationV2RunStatus,
]);
export type OrchestratorMcpThreadStatus = typeof OrchestratorMcpThreadStatus.Type;

const OrchestratorMcpProjectTarget = Schema.optional(
  ProjectId.annotate({
    description: "Project to use. Default: your thread's project. Required outside a thread.",
  }),
);

/**
 * A linked environment to act in instead of this one. The tools that take it
 * forward the call there, where the link's access and the caller's own modes
 * both apply.
 */
export const OrchestratorMcpEnvironmentTarget = Schema.optional(
  EnvironmentId.annotate({
    description:
      "Linked environment to act in. Omit for this one. Ids are then that environment's.",
  }),
);

// Codex hides `minimum` and `maximum` from the model, so a value above the maximum clamps on
// decode instead of failing the call; pagination returns the rest. Values below 1 still fail:
// 0 asks for nothing, and answering it with one item would be a different request.
export const clampedPositiveInt = (maximum: number) =>
  PositiveInt.pipe(
    Schema.decodeTo(
      PositiveInt.check(Schema.isLessThanOrEqualTo(maximum)),
      SchemaTransformation.transform({
        decode: (value) => Math.min(value, maximum),
        encode: (value) => value,
      }),
    ),
  );

export const OrchestratorMcpThreadListInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: OrchestratorMcpProjectTarget,
  allProjects: Schema.optional(Schema.Boolean),
  statuses: Schema.optional(
    Schema.Array(OrchestratorMcpThreadStatus).check(Schema.isMaxLength(10)),
  ),
  titleContains: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  settled: Schema.optional(Schema.Boolean),
  snoozed: Schema.optional(Schema.Boolean),
  includeSubagents: Schema.optional(Schema.Boolean),
  cursor: Schema.optional(NonNegativeInt),
  limit: Schema.optional(clampedPositiveInt(100)),
});
export type OrchestratorMcpThreadListInput = typeof OrchestratorMcpThreadListInput.Type;

/** state is null until the host is read. */
export const OrchestratorMcpThreadPullRequest = Schema.Struct({
  ...ThreadPullRequestKey.fields,
  url: TrimmedNonEmptyString,
  source: ThreadPullRequestLinkSource,
  state: Schema.NullOr(PullRequestState),
  watching: Schema.Boolean,
  watchStartedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestratorMcpThreadPullRequest = typeof OrchestratorMcpThreadPullRequest.Type;

/** Background work still open on the thread, as its provider reported it. */
export const OrchestratorMcpThreadBackgroundTask = Schema.Struct({
  taskId: TrimmedNonEmptyString,
  kind: Schema.Literals(["subagent", "command", "monitor", "background_task"]),
  description: Schema.optional(TrimmedNonEmptyString),
  /** The agent waits on this command or monitor. Other kinds always hold the thread. */
  awaited: Schema.optional(Schema.Literal(true)),
  childThreadId: Schema.optional(ThreadId),
});
export type OrchestratorMcpThreadBackgroundTask = typeof OrchestratorMcpThreadBackgroundTask.Type;

export const OrchestratorMcpThreadListItem = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  link: Schema.optional(Schema.String),
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  status: OrchestratorMcpThreadStatus,
  latestRunId: Schema.NullOr(RunId),
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  linkedPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
  /** Up to 5 open linked pull requests, watched first; list_thread_pull_requests pages all of them. */
  pullRequests: Schema.optional(Schema.Array(OrchestratorMcpThreadPullRequest)),
  pullRequestCount: Schema.optional(NonNegativeInt),
  openPullRequestCount: Schema.optional(NonNegativeInt),
  settled: Schema.Boolean,
  settledAt: Schema.NullOr(IsoDateTime),
  snoozed: Schema.Boolean,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  /** Absent from linked environments that predate it. */
  pinned: Schema.optional(Schema.Boolean),
  /** Absent from linked environments that predate it. */
  blockedOnThreadWait: Schema.optional(Schema.Boolean),
  /** Absent from linked environments that predate it. */
  pendingBackgroundTasks: Schema.optional(Schema.Array(OrchestratorMcpThreadBackgroundTask)),
  parentThreadId: Schema.NullOr(ThreadId),
  relationshipToParent: Schema.NullOr(Schema.Literals(["fork", "subagent"])),
  /** The linked environment's thread that delegated this one; absent otherwise. */
  delegatedFrom: Schema.optional(OrchestrationV2DelegatedFrom),
  itemCount: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestratorMcpThreadListItem = typeof OrchestratorMcpThreadListItem.Type;

export const OrchestratorMcpThreadListResult = Schema.Struct({
  /** null with `allProjects`. */
  projectId: Schema.NullOr(ProjectId),
  currentThreadId: Schema.NullOr(ThreadId),
  threads: Schema.Array(OrchestratorMcpThreadListItem),
  nextCursor: Schema.NullOr(NonNegativeInt),
  total: NonNegativeInt,
});
export type OrchestratorMcpThreadListResult = typeof OrchestratorMcpThreadListResult.Type;

export const OrchestratorMcpThreadReadInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  itemId: Schema.optional(TurnItemId),
  textOffset: Schema.optional(NonNegativeInt),
  view: Schema.optional(Schema.Literals(["messages", "activity"])),
  afterPosition: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1))),
  beforePosition: Schema.optional(NonNegativeInt),
  limit: Schema.optional(clampedPositiveInt(100)).annotate({ description: "Max 100." }),
  runLimit: Schema.optional(clampedPositiveInt(50)).annotate({ description: "Max 50." }),
  maxCharsPerItem: Schema.optional(clampedPositiveInt(20_000)).annotate({
    description: "Max 20000.",
  }),
});
export type OrchestratorMcpThreadReadInput = typeof OrchestratorMcpThreadReadInput.Type;

export const OrchestratorMcpThreadDetail = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: Schema.String,
  link: Schema.optional(Schema.String),
  createdBy: OrchestrationV2Actor,
  creationSource: OrchestrationV2CreationSource,
  status: OrchestratorMcpThreadStatus,
  latestRunId: Schema.NullOr(RunId),
  activeRunId: Schema.NullOr(RunId),
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  linkedPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
  /** Up to 5 open linked pull requests, watched first, on the first page only; list_thread_pull_requests pages all of them. */
  pullRequests: Schema.optional(Schema.Array(OrchestratorMcpThreadPullRequest)),
  pullRequestCount: Schema.optional(NonNegativeInt),
  openPullRequestCount: Schema.optional(NonNegativeInt),
  titleRegeneration: Schema.NullOr(ThreadTitleRegeneration),
  lastTitleRegeneration: Schema.optional(Schema.NullOr(LastThreadTitleRegeneration)),
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  parentThreadId: Schema.NullOr(ThreadId),
  relationshipToParent: Schema.NullOr(Schema.Literals(["fork", "subagent"])),
  /** The linked environment's thread that delegated this one; absent otherwise. */
  delegatedFrom: Schema.optional(OrchestrationV2DelegatedFrom),
  runCount: NonNegativeInt,
  itemCount: NonNegativeInt,
  pendingRequestCount: NonNegativeInt,
  archived: Schema.Boolean,
  settled: Schema.Boolean,
  settledAt: Schema.NullOr(IsoDateTime),
  snoozed: Schema.Boolean,
  snoozedUntil: Schema.NullOr(IsoDateTime),
  /** Absent from linked environments that predate it. */
  pinned: Schema.optional(Schema.Boolean),
  /** Absent from linked environments that predate it. */
  blockedOnThreadWait: Schema.optional(Schema.Boolean),
  /** Absent from linked environments that predate it. */
  pendingBackgroundTasks: Schema.optional(Schema.Array(OrchestratorMcpThreadBackgroundTask)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestratorMcpThreadDetail = typeof OrchestratorMcpThreadDetail.Type;

export const OrchestratorMcpThreadRun = Schema.Struct({
  runId: RunId,
  ordinal: PositiveInt,
  status: OrchestrationV2RunStatus,
  providerInstanceId: ProviderInstanceId,
  model: Schema.String,
  executedModel: Schema.optional(OrchestratorMcpExecutedModel),
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestratorMcpThreadRun = typeof OrchestratorMcpThreadRun.Type;

export const OrchestratorMcpThreadTimelineItem = Schema.Struct({
  position: NonNegativeInt,
  visibility: Schema.Literals(["local", "inherited", "synthetic"]),
  sourceThreadId: ThreadId,
  itemId: TurnItemId,
  subagentId: Schema.optional(NodeId),
  runId: Schema.NullOr(RunId),
  messageId: Schema.NullOr(MessageId),
  createdBy: Schema.NullOr(OrchestrationV2Actor),
  creationSource: Schema.NullOr(OrchestrationV2CreationSource),
  senderThreadId: Schema.optional(ThreadId),
  type: Schema.String,
  status: OrchestrationV2TurnItemStatus,
  title: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  textTruncated: Schema.Boolean,
  nextTextOffset: Schema.optional(Schema.NullOr(NonNegativeInt)),
  updatedAt: IsoDateTime,
});
export type OrchestratorMcpThreadTimelineItem = typeof OrchestratorMcpThreadTimelineItem.Type;

export const OrchestratorMcpThreadReadResult = Schema.Struct({
  thread: OrchestratorMcpThreadDetail,
  recentRuns: Schema.Array(OrchestratorMcpThreadRun),
  items: Schema.Array(OrchestratorMcpThreadTimelineItem),
  nextPosition: Schema.NullOr(NonNegativeInt),
  hasMore: Schema.Boolean,
  /** null when nothing is older than the page. Missing from peers that only read forward. */
  earlierPosition: Schema.optional(Schema.NullOr(NonNegativeInt)),
  /** How to read the rest of cut-off items; present only when an item has `textTruncated`. */
  note: Schema.optional(Schema.String),
});
export type OrchestratorMcpThreadReadResult = typeof OrchestratorMcpThreadReadResult.Type;

export const OrchestratorMcpThreadSendInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  message: OrchestratorMcpPrompt,
  mode: Schema.optional(Schema.Literals(["auto", "queue", "steer", "restart"])),
  freshContext: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Start a new provider session without the thread's earlier context, like /clear. Never steers.",
    }),
  ),
  outputSchema: Schema.optional(
    Schema.Record(Schema.String, Schema.Json).annotate({
      description:
        "JSON Schema for a result the turn must return as data, read back as `output` from `stego_thread_wait`. Never steers.",
    }),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpThreadSendInput = typeof OrchestratorMcpThreadSendInput.Type;

export const OrchestratorMcpThreadSendResult = Schema.Struct({
  threadId: ThreadId,
  link: Schema.optional(Schema.String),
  messageId: MessageId,
  runId: RunId,
  taskId: Schema.optional(NodeId),
  status: OrchestrationV2RunStatus,
  delivery: Schema.Literals(["started", "queued", "steered", "restarted"]),
});
export type OrchestratorMcpThreadSendResult = typeof OrchestratorMcpThreadSendResult.Type;

export const OrchestratorMcpThreadWaitInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  runId: Schema.optional(RunId),
  timeoutMs: Schema.optional(Schema.Finite).annotate({
    description: "Default 30000, max 45000.",
  }),
  untilDelegatedWorkSettled: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Also wait for its delegated and background tasks and their completions to settle. `resultRun` then names the run with its final answer.",
    }),
  ),
  untilOutput: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Also wait for the `output` the run was asked for, which a later turn may submit.",
    }),
  ),
});
export type OrchestratorMcpThreadWaitInput = typeof OrchestratorMcpThreadWaitInput.Type;

export const OrchestratorMcpThreadWaitResult = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  status: OrchestratorMcpThreadStatus,
  timedOut: Schema.Boolean,
  next: Schema.optional(OrchestratorMcpRunningTaskNext),
  /** With untilDelegatedWorkSettled, once settled: the run whose reply is the thread's result. */
  resultRun: Schema.optional(Schema.Struct({ runId: RunId, status: OrchestrationV2RunStatus })),
  /** What the run returned against the `outputSchema` it was sent with. Absent until submitted. */
  output: Schema.optional(Schema.Json),
});
export type OrchestratorMcpThreadWaitResult = typeof OrchestratorMcpThreadWaitResult.Type;

export const OrchestratorMcpThreadInterruptInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  threadId: ThreadId,
  runId: Schema.optional(RunId),
  reason: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
  /**
   * Stop the thread as its Stop button does instead: interrupt its running
   * turn whichever run that is, hold its queued messages, end its pull request
   * watches and stop every task it delegated. `runId` is then not used.
   */
  stop: Schema.optional(Schema.Boolean),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpThreadInterruptInput = typeof OrchestratorMcpThreadInterruptInput.Type;

export const OrchestratorMcpThreadInterruptResult = Schema.Struct({
  threadId: ThreadId,
  runId: Schema.NullOr(RunId),
  status: Schema.Union([
    Schema.Literal("interrupt_requested"),
    Schema.Literal("no_active_run"),
    Schema.Literals(["completed", "failed", "cancelled", "interrupted", "rolled_back"]),
  ]),
});
export type OrchestratorMcpThreadInterruptResult = typeof OrchestratorMcpThreadInterruptResult.Type;

export const OrchestratorMcpCapabilitiesInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  search: Schema.optional(
    TrimmedNonEmptyString.check(Schema.isMaxLength(200)).annotate({
      description: "Match model ids and labels. Replaces the short list.",
    }),
  ),
});
export type OrchestratorMcpCapabilitiesInput = typeof OrchestratorMcpCapabilitiesInput.Type;

export const OrchestratorMcpModelOption = Schema.Struct({
  id: Schema.String,
  values: Schema.Array(ProviderOptionSelectionValue),
  default: Schema.optional(ProviderOptionSelectionValue),
});
export type OrchestratorMcpModelOption = typeof OrchestratorMcpModelOption.Type;

export const OrchestratorMcpProviderCapability = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  driverKind: ProviderDriverKind,
  displayName: Schema.NullOr(Schema.String),
  models: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      /** Omitted when it only restates the id. */
      label: Schema.optional(Schema.String),
      options: Schema.optional(Schema.Array(OrchestratorMcpModelOption)),
      /** Set only on the user's favorite models. */
      favorite: Schema.optional(Schema.Literal(true)),
    }),
  ),
  /** Models left out of `models`: unlisted visible models, or matches past the cap with `search`. */
  omittedModels: Schema.optional(NonNegativeInt),
  runtimeModes: Schema.optional(Schema.Array(RuntimeMode)),
  /** The account's limits that have not reset yet. */
  usage: Schema.optional(
    Schema.Array(
      Schema.Struct({
        label: Schema.String,
        usedPercent: Schema.Number,
        resetsAt: Schema.optional(IsoDateTime),
      }),
    ),
  ),
  /** The accounts that take over from each other. A bot on one of them uses them all. */
  pool: Schema.optional(Schema.String),
  canRunChildTask: Schema.Boolean,
  canRunCrossProviderChildTask: Schema.Boolean,
  constraints: Schema.Array(Schema.String),
});
export type OrchestratorMcpProviderCapability = typeof OrchestratorMcpProviderCapability.Type;

/** One message of a conversation moved here from another environment. */
export const OrchestratorMcpImportedMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String.check(Schema.isMaxLength(200_000)),
  createdAt: IsoDateTime,
});
export type OrchestratorMcpImportedMessage = typeof OrchestratorMcpImportedMessage.Type;

export const OrchestratorMcpThreadImportInput = Schema.Struct({
  /** Where the conversation comes from; with `handoffId`, this names the import. */
  source: Schema.Struct({
    environmentId: EnvironmentId,
    threadId: ThreadId,
    handoffId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  }),
  projectId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(512)),
  modelSelection: ModelSelection,
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  /** The checkout the thread works in here, already prepared. Omit for the project root. */
  worktreePath: Schema.optional(TrimmedNonEmptyString),
  branch: Schema.optional(GitRefName),
  /**
   * The thread's git work, uploaded with stego_attachment_prepare_upload: a
   * bundle of its branch and working tree. It lands in a new worktree here,
   * which the thread then works in; worktreePath must then be omitted.
   */
  bundle: Schema.optional(
    Schema.Struct({
      attachmentId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
      branch: Schema.NullOr(GitRefName),
      tip: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
      snapshot: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
    }),
  ),
  messages: Schema.Array(OrchestratorMcpImportedMessage).check(Schema.isMaxLength(2_000)),
  /** Sent as the thread's first message here, so its agent picks up where it left off. */
  continuationPrompt: Schema.optional(OrchestratorMcpPrompt),
});
export type OrchestratorMcpThreadImportInput = typeof OrchestratorMcpThreadImportInput.Type;

/** The message that starts a moved thread's first turn where it landed. */
export const threadMoveMessageId = (threadId: ThreadId) => MessageId.make(`${threadId}:continue`);

/**
 * Whether a user message is the one a move started the thread with. It names the thread it
 * came from as its sender, and clients draw it as a divider instead of a message.
 */
export const isThreadMoveMessage = (message: {
  readonly id: string;
  readonly linkedSender?: unknown;
}): boolean =>
  message.linkedSender !== undefined && /^thread:import:[0-9a-f]+:continue$/.test(message.id);

export const OrchestratorMcpThreadImportResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  /** False when this import already happened; the thread is returned as it is. */
  created: Schema.Boolean,
  runId: Schema.NullOr(RunId),
});
export type OrchestratorMcpThreadImportResult = typeof OrchestratorMcpThreadImportResult.Type;

export const OrchestratorMcpThreadHandoffInput = Schema.Struct({
  environmentId: Schema.optional(
    EnvironmentId.annotate({
      description: "Suggested machine, linked or not. Omit to let the user pick.",
    }),
  ),
  projectId: Schema.optional(
    ProjectId.annotate({
      description: "That environment's project; omit for the one with this thread's repository.",
    }),
  ),
  continuationPrompt: Schema.optional(
    OrchestratorMcpPrompt.annotate({
      description: "What is left to do.",
    }),
  ),
});
export type OrchestratorMcpThreadHandoffInput = typeof OrchestratorMcpThreadHandoffInput.Type;

export const OrchestratorMcpThreadHandoffResult = Schema.Struct({
  /** The user was asked; the thread moves only if they accept. */
  state: Schema.Literal("proposed"),
  /** The suggested environment, when one was named. */
  environmentId: Schema.NullOr(EnvironmentId),
  label: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export type OrchestratorMcpThreadHandoffResult = typeof OrchestratorMcpThreadHandoffResult.Type;

export const OrchestratorMcpEnvironmentLink = Schema.Struct({
  environmentId: EnvironmentId,
  label: Schema.String,
  /** Whether it answered just now. An expired link must be linked again there. */
  status: Schema.Literals(["reachable", "unreachable", "expired"]),
  /** The most the linked environment lets this one's agents do there. */
  access: AuthMcpClientAccess,
  expiresAt: IsoDateTime,
  lastError: Schema.NullOr(Schema.String),
});
export type OrchestratorMcpEnvironmentLink = typeof OrchestratorMcpEnvironmentLink.Type;

export const OrchestratorMcpEnvironmentLinksResult = Schema.Struct({
  environmentId: EnvironmentId,
  links: Schema.Array(OrchestratorMcpEnvironmentLink),
  /** What to do when the machine the user means is not among `links`. */
  notListed: Schema.String,
});
export type OrchestratorMcpEnvironmentLinksResult =
  typeof OrchestratorMcpEnvironmentLinksResult.Type;

export const OrchestratorMcpCapabilitiesResult = Schema.Struct({
  parentThreadId: Schema.NullOr(ThreadId),
  inheritedProviderInstanceId: Schema.NullOr(ProviderInstanceId),
  inheritedModel: Schema.NullOr(Schema.String),
  inheritedOptions: Schema.optional(Schema.Array(ProviderOptionSelection)),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  /**
   * Absent without a usable pool, and from linked environments on older versions. Ahead of the
   * providers, because some agents cut off the end of a long result.
   */
  pools: Schema.optional(
    Schema.Array(
      Schema.Struct({
        poolId: ProviderPoolId,
        displayName: Schema.NullOr(Schema.String),
        driverKind: ProviderDriverKind,
        memberInstanceIds: Schema.Array(ProviderInstanceId),
      }),
    ),
  ),
  providers: Schema.Array(OrchestratorMcpProviderCapability),
  features: Schema.Struct({
    appOwnedSubagents: Schema.Boolean,
    asyncPolling: Schema.Boolean,
    cancellation: Schema.Boolean,
    batchThreadCreation: Schema.Boolean,
    threadManagement: Schema.Boolean,
    incrementalThreadRead: Schema.Boolean,
    scheduledTasks: Schema.Boolean,
    maxBatchThreads: Schema.Number,
  }),
});
export type OrchestratorMcpCapabilitiesResult = typeof OrchestratorMcpCapabilitiesResult.Type;

export const OrchestratorMcpScheduleTaskInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: OrchestratorMcpProjectTarget,
  prompt: OrchestratorMcpPrompt,
  schedule: OrchestratorMcpSchedule,
  title: Schema.optional(OrchestratorMcpTitle),
  enabled: Schema.optional(Schema.Boolean.annotate({ description: "Default true." })),
  bindToCurrentThread: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Post here, else new thread per run. Unset: true in own project, else false; updates keep it.",
    }),
  ),
  freshSession: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "Runs share one thread but each starts a fresh session. Unbound: the first run makes the thread.",
    }),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpScheduleTaskInput = typeof OrchestratorMcpScheduleTaskInput.Type;

/** `schedule_task` creates a task, or updates one when `scheduledTaskId` is given. */
export const OrchestratorMcpSaveScheduledTaskInput = Schema.Struct({
  ...OrchestratorMcpScheduleTaskInput.fields,
  scheduledTaskId: Schema.optional(ScheduledTaskId),
  prompt: Schema.optional(OrchestratorMcpPrompt),
  schedule: Schema.optional(OrchestratorMcpSchedule),
});
export type OrchestratorMcpSaveScheduledTaskInput =
  typeof OrchestratorMcpSaveScheduledTaskInput.Type;

export const OrchestratorMcpScheduledTask = Schema.Struct({
  scheduledTaskId: ScheduledTaskId,
  title: Schema.String,
  prompt: Schema.String,
  enabled: Schema.Boolean,
  projectId: ProjectId,
  boundThreadId: Schema.NullOr(ThreadId),
  freshSession: Schema.Boolean,
  schedule: ScheduledTaskSchedule,
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunStatus: ScheduledTaskRunStatus,
  webhookUrl: Schema.optional(Schema.String).annotate({
    description:
      "Webhook bearer URL, returned only on task creation to callers allowed to run it. Lists and updates omit it; the user can copy it from Settings. Creation may omit it without Stego Connect remote access or run permission.",
  }),
  webhookSignature: Schema.optional(Schema.Literals(["none", "set"])),
  blockedByPolicy: Schema.optional(Schema.String).annotate({
    description: "Present when an administrator's policy stops this task from running.",
  }),
});
export type OrchestratorMcpScheduledTask = typeof OrchestratorMcpScheduledTask.Type;

export const OrchestratorMcpScheduleTaskResult = OrchestratorMcpScheduledTask;
export type OrchestratorMcpScheduleTaskResult = typeof OrchestratorMcpScheduleTaskResult.Type;

export const OrchestratorMcpListScheduledTasksInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  projectId: Schema.optional(
    ProjectId.annotate({
      description: "Default: your thread's project, or all outside a thread.",
    }),
  ),
  scheduledTaskId: Schema.optional(ScheduledTaskId),
});
export type OrchestratorMcpListScheduledTasksInput =
  typeof OrchestratorMcpListScheduledTasksInput.Type;

export const OrchestratorMcpListScheduledTasksResult = Schema.Struct({
  tasks: Schema.Array(OrchestratorMcpScheduledTask),
});
export type OrchestratorMcpListScheduledTasksResult =
  typeof OrchestratorMcpListScheduledTasksResult.Type;

export const OrchestratorMcpUpdateScheduledTaskInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  scheduledTaskId: ScheduledTaskId,
  prompt: Schema.optional(OrchestratorMcpPrompt),
  title: Schema.optional(OrchestratorMcpTitle),
  schedule: Schema.optional(OrchestratorMcpSchedule),
  enabled: Schema.optional(Schema.Boolean),
  bindToCurrentThread: Schema.optional(Schema.Boolean),
  freshSession: Schema.optional(Schema.Boolean),
});
export type OrchestratorMcpUpdateScheduledTaskInput =
  typeof OrchestratorMcpUpdateScheduledTaskInput.Type;

// Not trimmed: whitespace in a password matters. The check stays out of the advertised schema.
const PastedSecretValue = Schema.String.check(
  Schema.makeFilter((value: string) => value.length > 0, { expected: "a non-empty string" }),
);

const RequestSecretFields = Schema.Array(
  Schema.Struct({
    name: TrimmedNonEmptyString.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]{0,31}$/)),
    label: TrimmedNonEmptyString,
    placeholder: Schema.optional(TrimmedNonEmptyString),
    secret: Schema.optional(Schema.Boolean).annotate({
      description: "false shows the typed value, e.g. an email.",
    }),
  }),
)
  .check(Schema.isMinLength(1), Schema.isMaxLength(8))
  .check(
    Schema.makeFilter((fields) =>
      new Set(fields.map((field) => field.name)).size === fields.length
        ? true
        : "Field names must be unique.",
    ),
  );

export const OrchestratorMcpRequestSecretInput = Schema.Struct({
  label: TrimmedNonEmptyString.annotate({
    description: "Card title, such as 'GitHub webhook secret'.",
  }),
  reason: TrimmedNonEmptyString.annotate({
    description: "What it is for and where to get it. A link goes in `url`.",
  }),
  url: Schema.optional(
    TrimmedNonEmptyString.check(
      Schema.makeFilter((value) => secretRequestPageUrl(value) !== null, {
        expected: "an http(s) URL",
      }),
    ),
  ).annotate({
    description: "Sign-in or setup page for the value. Shown as a button.",
  }),
  placeholder: Schema.optional(TrimmedNonEmptyString),
  delivery: Schema.optional(Schema.Literals(["secretRef", "file"])).annotate({
    description: "secretRef (default) for a Stego tool; file for a command.",
  }),
  fields: Schema.optional(RequestSecretFields).annotate({
    description:
      'Values only the user has, in one card, e.g. email + password, with delivery "file". Returns `files` by name.',
  }),
  value: Schema.optional(PastedSecretValue).annotate({
    description: "Pasted in this thread; no card.",
  }),
  /** Default 10 minutes. */
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 60 * 60 * 1_000 })),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId).annotate({
    description: "Retry key.",
  }),
});
export type OrchestratorMcpRequestSecretInput = typeof OrchestratorMcpRequestSecretInput.Type;

export const OrchestratorMcpRequestSecretResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("saved"),
    secretRef: SecretRef.annotate({
      description: "One-use. Pass to a tool that accepts a secretRef. You never see the value.",
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("saved").annotate({ description: "file holds the value." }),
    file: Schema.String.annotate({
      description:
        "Owner-only file with the value. Read it inside commands and never print it. Deleted after 24 hours.",
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("saved"),
    files: Schema.Record(Schema.String, Schema.String).annotate({
      description: "One file per field name, used like `file`.",
    }),
  }),
  Schema.Struct({
    status: Schema.Literals(["declined", "cancelled", "timed_out"]).annotate({
      description:
        "declined: user chose not to; don't ask again. cancelled: ended with the run. timed_out: no answer in time. After cancelled or timed_out, ask again with a new `clientRequestId` only if still needed.",
    }),
    note: Schema.optional(Schema.String).annotate({ description: "What to do next." }),
  }),
]);
export type OrchestratorMcpRequestSecretResult = typeof OrchestratorMcpRequestSecretResult.Type;

export const OrchestratorMcpEnvironmentLinkInput = Schema.Struct({
  environmentId: Schema.optional(EnvironmentId).annotate({
    description:
      "The machine, when known, e.g. from a mentioned machine. Otherwise the user picks it in the card.",
  }),
  url: Schema.optional(TrimmedNonEmptyString).annotate({
    description:
      "Only an address the user gave: https, Tailscale, LAN or loopback. Never guess one.",
  }),
  hint: Schema.optional(TrimmedNonEmptyString).annotate({
    description: 'The user\'s words for the machine, e.g. "vps". Preselects it in the card.',
  }),
  reason: Schema.optional(TrimmedNonEmptyString).annotate({
    description: "One sentence for the card.",
  }),
  requestedAccess: Schema.optional(AuthMcpClientAccess).annotate({
    description: "Suggested access. The user picks; default approval-required.",
  }),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpEnvironmentLinkInput = typeof OrchestratorMcpEnvironmentLinkInput.Type;

export const OrchestratorMcpEnvironmentLinkResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("pending").annotate({
      description:
        "The card is waiting for the user. Their answer arrives as a message in this thread.",
    }),
    turnItemId: TurnItemId,
  }),
  Schema.Struct({
    status: Schema.Literal("linked"),
    environmentId: EnvironmentId.annotate({
      description: "Pass it as environmentId to act there; stego_environment_links lists it.",
    }),
    label: Schema.String,
    access: AuthMcpClientAccess.annotate({ description: "The access the user chose." }),
  }),
  Schema.Struct({
    status: Schema.Literals(["declined", "cancelled"]).annotate({
      description:
        "declined: the user chose not to. cancelled: the card closed unanswered, when the thread was stopped or archived.",
    }),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    message: Schema.String.annotate({
      description: "Why the other environment refused the link, as the user saw it.",
    }),
  }),
]);
export type OrchestratorMcpEnvironmentLinkResult = typeof OrchestratorMcpEnvironmentLinkResult.Type;

export const OrchestratorMcpEnvironmentUnlinkInput = Schema.Struct({
  environmentId: EnvironmentId.annotate({
    description: "The linked environment to forget, from stego_environment_links.",
  }),
});
export type OrchestratorMcpEnvironmentUnlinkInput =
  typeof OrchestratorMcpEnvironmentUnlinkInput.Type;

export const OrchestratorMcpEnvironmentUnlinkResult = Schema.Struct({
  environmentId: EnvironmentId,
  removed: Schema.Boolean,
  endedThere: Schema.Boolean,
});
export type OrchestratorMcpEnvironmentUnlinkResult =
  typeof OrchestratorMcpEnvironmentUnlinkResult.Type;

export const OrchestratorMcpDeleteScheduledTaskInput = Schema.Struct({
  environmentId: OrchestratorMcpEnvironmentTarget,
  scheduledTaskId: ScheduledTaskId,
});
export type OrchestratorMcpDeleteScheduledTaskInput =
  typeof OrchestratorMcpDeleteScheduledTaskInput.Type;

export const OrchestratorMcpDeleteScheduledTaskResult = Schema.Struct({
  scheduledTaskId: ScheduledTaskId,
  deleted: Schema.Boolean,
});
export type OrchestratorMcpDeleteScheduledTaskResult =
  typeof OrchestratorMcpDeleteScheduledTaskResult.Type;

export class OrchestratorMcpFailure extends Schema.TaggedError<OrchestratorMcpFailure>()(
  "OrchestratorMcpFailure",
  {
    code: Schema.Literals([
      "capability_denied",
      "parent_not_active",
      "provider_unavailable",
      "model_unavailable",
      "runtime_mode_escalation_denied",
      "interaction_mode_escalation_denied",
      "task_not_found",
      "task_not_cancellable",
      "thread_not_found",
      "run_not_found",
      "thread_not_sendable",
      "thread_not_interruptible",
      "invalid_request",
      "orchestration_error",
      "thread_credential_required",
      "target_required",
      "bot_not_found",
      "bot_unavailable",
      "bot_delegation_cycle",
    ]),
    message: Schema.String,
  },
) {}

/** One teammate bot as `bot_list` returns it. */
/** The master leads the captains, and a captain leads the teammates of one project. */
export const OrchestratorMcpBotRole = Schema.Literals(["master", "captain", "teammate"]);
export type OrchestratorMcpBotRole = typeof OrchestratorMcpBotRole.Type;

export const OrchestratorMcpBotSummary = Schema.Struct({
  botId: BotId,
  name: TrimmedNonEmptyString,
  role: OrchestratorMcpBotRole,
  purpose: TrimmedNonEmptyString,
  projectId: ProjectId,
  /** The project's title. Absent for the master, who has none, and once the project is gone. */
  project: Schema.optionalKey(Schema.String),
  /** busy means a task is executing or awaiting approval now; its queue still accepts more work. */
  availability: Schema.Literals(["available", "busy"]),
});
export type OrchestratorMcpBotSummary = typeof OrchestratorMcpBotSummary.Type;

// `Schema.Struct({})` advertises a null-rejection schema and `Schema.ObjectKeyword` an
// array-or-object union, both invalid where MCP wants an object input schema. A record of
// nothing is the honest no-parameters shape: an object, with no keys accepted.
export const OrchestratorMcpBotListInput = Schema.Record(Schema.String, Schema.Never);
export type OrchestratorMcpBotListInput = typeof OrchestratorMcpBotListInput.Type;

export const OrchestratorMcpBotListResult = Schema.Struct({
  bots: Schema.Array(OrchestratorMcpBotSummary),
});
export type OrchestratorMcpBotListResult = typeof OrchestratorMcpBotListResult.Type;

export const OrchestratorMcpBotSendInput = Schema.Struct({
  botId: BotId.annotate({
    description: "The bot's id from `bot_list`, or its exact name.",
  }),
  taskId: Schema.optional(BotTaskId).annotate({
    description:
      "A job of that bot which is not over, from `bot_send` or `bot_tasks`: adds `prompt` to it instead of starting another.",
  }),
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(120_000)).annotate({
    description:
      "Everything the teammate needs: it sees no part of this conversation. Quote files or diffs instead of pointing back here.",
  }),
  kind: Schema.optional(
    Schema.Literals(["chat", "task"]).annotate({
      description:
        "'task' (default) assigns tracked work in the teammate's project workspace. 'chat' asks it something read-only.",
    }),
  ),
  clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
});
export type OrchestratorMcpBotSendInput = typeof OrchestratorMcpBotSendInput.Type;

export const ORCHESTRATOR_MCP_BOT_SEND_NEXT =
  "The teammate's completion reports back to you as a new queued message. Do not wait or poll: end your turn, and answer the owner only when the report arrives.";

export const ORCHESTRATOR_MCP_BOT_SEND_ADDED_NEXT =
  "It is part of that job now: the bot reads it at its next step, or with the job when its turn comes. The job still reports back once, at its end, so do not wait for an answer.";

export const OrchestratorMcpBotSendResult = Schema.Struct({
  taskId: BotTaskId,
  botId: BotId,
  ordinal: Schema.Int,
  status: BotTaskStatus,
  next: Schema.String,
});
export type OrchestratorMcpBotSendResult = typeof OrchestratorMcpBotSendResult.Type;

/** Room for a character, not for a manual. The owner may approve a longer one: `BOT_SOUL_LIMIT`. */
const BOT_SOUL_PROPOSAL_MAX = 2_000;

// The model sees the schema of the text before it is trimmed, so all it should know stands there.
const describedText = (maxLength: number, description: string) =>
  Schema.String.check(Schema.isMaxLength(maxLength))
    .annotate({ description })
    .pipe(Schema.decodeTo(TrimmedNonEmptyString));

/**
 * How a model writes a whole SOUL.md, for a bot it proposes as well as for itself. An expert's name
 * alone makes no model better, its rules do. They follow the role souls of Crewly, pstack's bot
 * designer and The Agency; what stays out follows Hermes and OpenClaw (all MIT).
 */
export const BOT_SOUL_GUIDE = `12 to 25 lines in the owner's language, the headings too, that speak to the bot politely. First \`# Name\` and who it is: "You are a UI expert for shops people use on their phones", not "You do UI tasks", with the standard it never drops. Then four sections: how it works, as the steps a senior takes, in order; its rules, five to eight; what it must have seen itself before it says done; how it talks, in a voice of its own: its temper, how formal, one sentence it would really say. A rule says what to do, in a way others can check and in the field's own measures, and what goes wrong without it: "Give every screen you change a loading, an empty and an error state, because people meet them on a bad day" is one, "write clean code" is not. Write what an expert here knows and a careful generalist forgets, for this product and the people who use it, above all the mistakes that cost most. Rules set how good the work is: they order no feature, and what the owner should decide goes to them with a suggestion. A check is something an agent can do on its own machine, never with real people's money or data. The bot reads this in every turn, so a costly step or check names the change that calls for it, "when a query changed, ...", and a ban names its exception. Then try it on two jobs and narrow what does not fit: a typo on one button sets off no more than a look at that button, and an ordinary job can be done well without breaking a rule. Say each thing once, in the field's own words. Leave out praise, a life story, its purpose, counts that will change, and what every bot is told anyway: small changes, safety, reports. No paths, commands, model names, permissions or secrets.`;

const OrchestratorMcpNewBot = Schema.Struct({
  name: describedText(
    BOT_SUGGESTION_TITLE_MAX_LENGTH,
    "A short name in the owner's language, or the one the owner gave.",
  ),
  projectId: Schema.optional(ProjectId).annotate({
    description:
      "From `stego_project_list`. The master names one for every bot; a captain leaves it out.",
  }),
  purpose: describedText(
    BOT_SUGGESTION_ASK_MAX_LENGTH,
    "What it owns and what it leaves to others, in one or two sentences. Other bots choose it by this.",
  ),
  soul: describedText(
    BOT_SOUL_PROPOSAL_MAX,
    `Its complete SOUL.md, which makes it an expert. ${BOT_SOUL_GUIDE}`,
  ),
  target: Schema.Struct({
    providerInstanceId: OrchestratorMcpTarget.fields.providerInstanceId,
    driverKind: OrchestratorMcpTarget.fields.driverKind,
    model: OrchestratorMcpTarget.fields.model,
    options: OrchestratorMcpTarget.fields.options,
  }).annotate({
    description:
      "The AI it runs on, from `orchestrator_capabilities`: the strongest model for the captain and for hard building, a fast one for routine work, the owner's favorites before others. Put a bot that checks work on another provider than the one that builds, when two are connected. Avoid an account that is nearly used up unless it resets soon, and spread the bots over the accounts.",
  }),
  reason: describedText(200, "Why this AI suits it, in one plain sentence. The owner reads it."),
  runtimeMode: Schema.optional(
    OrchestratorMcpRuntimeMode.annotate({
      description: "Only when it needs less freedom than you have, such as a bot that only reads.",
    }),
  ),
});

// Flat, because the top level of a tool's input must be an object: the server refuses a call with
// both `bots` and `approve`, or neither.
export const OrchestratorMcpBotCreateInput = Schema.Struct({
  bots: Schema.optional(
    Schema.Array(OrchestratorMcpNewBot).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(BOT_TEAM_MAX),
    ),
  ),
  why: Schema.optional(
    describedText(
      BOT_SUGGESTION_WHY_MAX_LENGTH,
      "With `bots`: what the team is for and what you assumed, in the owner's language. The owner decides by this.",
    ),
  ),
  approve: Schema.optional(BotSuggestionId).annotate({
    description:
      "Alone, without `bots`: the proposalId the owner just said yes to in words, without a change.",
  }),
});
export type OrchestratorMcpBotCreateInput = typeof OrchestratorMcpBotCreateInput.Type;

export const OrchestratorMcpBotCreateResult = Schema.Struct({
  status: Schema.Literals(["proposed", "created"]),
  proposalId: BotSuggestionId,
  bots: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      project: Schema.String,
      /** What it becomes, as long as it is only proposed. */
      role: OrchestratorMcpBotRole,
      /** Null until the owner has approved. */
      botId: Schema.NullOr(BotId),
    }),
  ),
  next: Schema.String,
});
export type OrchestratorMcpBotCreateResult = typeof OrchestratorMcpBotCreateResult.Type;

export const OrchestratorMcpBotLearnInput = Schema.Struct({
  target: BotFileKind.annotate({
    description:
      "memory: a fact that helps in every turn. soul: who you are, your rules and how you speak. skill: how a kind of work is done here.",
  }),
  skill: Schema.optional(
    describedText(
      64,
      "With target skill: its name, lower case with hyphens, named after the kind of work.",
    ).pipe(Schema.decodeTo(BotSkillName)),
  ),
  description: Schema.optional(
    Schema.String.check(Schema.isMaxLength(160)).annotate({
      description: 'For a new skill, or to change it: "Use when <situation>. <What it gives>."',
    }),
  ),
  find: Schema.optional(
    Schema.String.annotate({
      description: "Exact text to replace, found once in the current file. Leave out to add.",
    }),
  ),
  text: Schema.optional(
    Schema.String.annotate({
      description:
        "The new text. Leave out with `find` to remove that text; for a skill, without the header.",
    }),
  ),
  title: describedText(
    BOT_SUGGESTION_TITLE_MAX_LENGTH,
    "What you want to keep, in the owner's language.",
  ),
  why: describedText(
    BOT_SUGGESTION_WHY_MAX_LENGTH,
    "What in this conversation or work shows it, in the owner's language. The owner decides by this line.",
  ),
  ownerAsked: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "True only when the owner told you to remember this in the message you answer, and `text` is their words, copied exactly.",
    }),
  ),
});
export type OrchestratorMcpBotLearnInput = typeof OrchestratorMcpBotLearnInput.Type;

export const OrchestratorMcpBotLearnResult = Schema.Struct({
  status: Schema.Literals(["saved", "waiting_for_owner", "exists", "declined_before"]),
  next: Schema.String,
});
export type OrchestratorMcpBotLearnResult = typeof OrchestratorMcpBotLearnResult.Type;

/** One routine as `bot_routines` and `bot_schedule` return it. */
export const OrchestratorMcpBotRoutine = Schema.Struct({
  routineId: BotRoutineId,
  botId: BotId,
  botName: Schema.String,
  name: Schema.String,
  instruction: Schema.String,
  schedule: BotRoutineSchedule,
  enabled: Schema.Boolean,
  /** In words, by the server's clock. Null while it is paused and once a single run is over. */
  nextRun: Schema.NullOr(Schema.String),
});
export type OrchestratorMcpBotRoutine = typeof OrchestratorMcpBotRoutine.Type;

export const OrchestratorMcpBotRoutinesInput = Schema.Record(Schema.String, Schema.Never);
export type OrchestratorMcpBotRoutinesInput = typeof OrchestratorMcpBotRoutinesInput.Type;

export const OrchestratorMcpBotRoutinesResult = Schema.Struct({
  /** The clock every schedule goes by. */
  now: Schema.String,
  routines: Schema.Array(OrchestratorMcpBotRoutine),
});
export type OrchestratorMcpBotRoutinesResult = typeof OrchestratorMcpBotRoutinesResult.Type;

// Flat, because the top level of a tool's input must be an object.
export const OrchestratorMcpBotScheduleInput = Schema.Struct({
  routineId: Schema.optional(BotRoutineId).annotate({
    description:
      "The routine to change, from `bot_routines`; what you leave out stays as it is. Leave it out for a new one, which needs `name`, `instruction` and `schedule`.",
  }),
  botId: Schema.optional(BotId).annotate({
    description:
      "For a new one: whose it is. Default: yours. Another bot, from `bot_list`, only when the owner names it: its runs answer the owner in that bot's own chat, and you do not hear of them.",
  }),
  name: Schema.optional(
    describedText(BOT_SUGGESTION_TITLE_MAX_LENGTH, "A short name in the owner's language."),
  ),
  instruction: Schema.optional(
    describedText(
      BOT_SUGGESTION_ASK_MAX_LENGTH,
      "What to do at each run, in the owner's language: what to look at, what is worth telling, and what to do when nothing is. Complete in itself, because this conversation may be forgotten by then. Leave out when it runs and that it repeats.",
    ),
  ),
  schedule: Schema.optional(
    // OpenCode sends a nested union as JSON text.
    Schema.Union([BotRoutineSchedule, Schema.fromJsonString(BotRoutineSchedule)]),
  ).annotate({
    description:
      "{type:'fixed_time',timeOfDay:'09:00',weekdays?:[1]} (0 is Sunday, without weekdays every day), {type:'interval',everyMs} (300000 or more) or {type:'once',runAt} (ISO date and time with offset). By the clock that `bot_routines` shows. As rarely as the purpose allows: every run is a full turn on the owner's account.",
  }),
  enabled: Schema.optional(Schema.Boolean).annotate({
    description:
      "false pauses it, true lets it run again. Turn one on again only when the owner wants it.",
  }),
  remove: Schema.optional(Schema.Boolean).annotate({
    description: "true, with only `routineId`, removes it for good.",
  }),
});
export type OrchestratorMcpBotScheduleInput = typeof OrchestratorMcpBotScheduleInput.Type;

export const OrchestratorMcpBotScheduleResult = Schema.Struct({
  status: Schema.Literals(["saved", "unchanged", "removed"]),
  routine: OrchestratorMcpBotRoutine,
  next: Schema.String,
});
export type OrchestratorMcpBotScheduleResult = typeof OrchestratorMcpBotScheduleResult.Type;

/** One task this bot delegated, as `bot_tasks` returns it. */
export const OrchestratorMcpBotTaskSummary = Schema.Struct({
  taskId: BotTaskId,
  botId: BotId,
  botName: TrimmedNonEmptyString,
  ordinal: Schema.Int,
  promptExcerpt: Schema.String,
  status: BotTaskStatus,
  /** The receipt summary or the failure once it ended, or what the work waits to get past. */
  outcomeSummary: Schema.NullOr(Schema.String),
  /** True until its result has reached you, also while the bot waits for work it handed on. */
  reportPending: Schema.Boolean,
});
export type OrchestratorMcpBotTaskSummary = typeof OrchestratorMcpBotTaskSummary.Type;

/** A job that is not over, with all its turns, as `bot_tasks` for one bot and `bot_stop` return it. */
export const OrchestratorMcpBotJob = Schema.Struct({
  taskId: BotTaskId,
  botName: TrimmedNonEmptyString,
  ordinal: Schema.Int,
  promptExcerpt: Schema.String,
  /** The owner, a routine or the bot that handed it on. */
  givenBy: Schema.String,
  /** In words: what it is doing or what it waits for. */
  state: Schema.String,
});
export type OrchestratorMcpBotJob = typeof OrchestratorMcpBotJob.Type;

export const OrchestratorMcpBotTasksInput = Schema.Struct({
  botId: Schema.optional(BotId).annotate({
    description:
      "You or a bot you lead: lists the jobs it still has open, whoever gave them, instead of the work you delegated.",
  }),
});
export type OrchestratorMcpBotTasksInput = typeof OrchestratorMcpBotTasksInput.Type;

export const OrchestratorMcpBotTasksResult = Schema.Struct({
  tasks: Schema.Array(Schema.Union([OrchestratorMcpBotTaskSummary, OrchestratorMcpBotJob])),
});
export type OrchestratorMcpBotTasksResult = typeof OrchestratorMcpBotTasksResult.Type;

export const OrchestratorMcpBotStopInput = Schema.Struct({
  taskIds: Schema.optional(
    Schema.Array(BotTaskId).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  ).annotate({
    description:
      "The jobs to stop, from `bot_tasks` or `bot_send`. All others of the same bot go on.",
  }),
  botId: Schema.optional(BotId).annotate({
    description: "Instead of `taskIds`: stops everything this bot does now and has in line.",
  }),
  reason: describedText(
    500,
    "Why, in one sentence in the owner's language. The owner reads it at the stopped job, and so do the bots that wait for it.",
  ),
});
export type OrchestratorMcpBotStopInput = typeof OrchestratorMcpBotStopInput.Type;

export const OrchestratorMcpBotStopResult = Schema.Struct({
  /** As they were before, also the jobs at other bots that were part of them. */
  stopped: Schema.Array(OrchestratorMcpBotJob),
  /** What the same bots still have to do. */
  goesOn: Schema.Array(OrchestratorMcpBotJob),
  next: Schema.String,
});
export type OrchestratorMcpBotStopResult = typeof OrchestratorMcpBotStopResult.Type;
