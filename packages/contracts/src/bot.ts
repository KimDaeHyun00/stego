import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  OmittedWhenNull,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { BOT_PLAN_MAX_LENGTH, CompletionOutcome, CompletionReceipt } from "./harness.ts";
import { OrchestrationV2ProviderFailure } from "./providerFailure.ts";
import { ModelSelection } from "./modelSelection.ts";

export const BotId = TrimmedNonEmptyString.pipe(Schema.brand("BotId"));
export type BotId = typeof BotId.Type;

export const BotTaskId = TrimmedNonEmptyString.pipe(Schema.brand("BotTaskId"));
export type BotTaskId = typeof BotTaskId.Type;

/** Blank or missing purposes fall back to this, so a bot always carries instructions. */
export const DEFAULT_BOT_PURPOSE = "General-purpose assistant";

export const BotAvatarHue = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 359 }));

export const Bot = Schema.Struct({
  id: BotId,
  name: TrimmedNonEmptyString,
  purpose: TrimmedNonEmptyString,
  /** Inputs the client mixes into the generated avatar; the server picks them at creation. */
  avatarSeed: TrimmedNonEmptyString,
  avatarHue: BotAvatarHue,
  projectId: ProjectId,
  /**
   * Where the bot's work runs when set: a concrete account, or a pool or chain through
   * the selection's own fields. Null rides the project and thread defaults at dispatch.
   */
  modelSelection: Schema.NullOr(ModelSelection),
  /** Opt-in gate: tasks must win owner approval of their plan before execution. */
  planGate: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type Bot = typeof Bot.Type;

/**
 * `planning`, `awaiting_approval` and `active` all occupy the bot's one serial slot. Approval has
 * no timeout: unattended owners may be away, and only an explicit reject cancels the wait.
 */
export const BotTaskStatus = Schema.Literals([
  "queued",
  "planning",
  "awaiting_approval",
  "active",
  "done",
  "failed",
  "cancelled",
]);
export type BotTaskStatus = typeof BotTaskStatus.Type;

export const BotPlanText = TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_PLAN_MAX_LENGTH));
export type BotPlanText = typeof BotPlanText.Type;

/**
 * `chat` is a plain exchange with the bot — no plan, no completion receipt. `task` is assigned
 * work the queue tracks end to end. Rows and requests predating the split mean `task`.
 */
export const BotTaskKind = Schema.Literals(["chat", "task"]);
export type BotTaskKind = typeof BotTaskKind.Type;

export const BotTask = Schema.Struct({
  id: BotTaskId,
  botId: BotId,
  /** Per-bot sequence the queue orders by. Never reused: a cancelled task keeps its place in history. */
  ordinal: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  prompt: TrimmedNonEmptyString,
  status: BotTaskStatus,
  /** The thread the task runs in once dispatched; null while it waits in the queue. */
  threadId: Schema.NullOr(ThreadId),
  /** The owner-visible plan artifact a gated task produces before execution. */
  plan: OmittedWhenNull(BotPlanText),
  /** The server-recorded task outcome; null until the task reaches a terminal queue state. */
  outcome: OmittedWhenNull(CompletionOutcome),
  /** The validated completion receipt when the agent produced one. */
  outcomeDetail: OmittedWhenNull(CompletionReceipt),
  kind: BotTaskKind.pipe(Schema.withDecodingDefault(Effect.succeed("task" as const))),
  /** The bot's closing words on a chat turn, captured so the conversation reads without the thread. */
  replyExcerpt: OmittedWhenNull(Schema.String),
  /** The provider's structured failure when the turn itself failed; null for every other ending. */
  failureDetail: OmittedWhenNull(OrchestrationV2ProviderFailure),
  createdAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
});
export type BotTask = typeof BotTask.Type;

export const BotListInput = Schema.Struct({});
export type BotListInput = typeof BotListInput.Type;

/** Active and archived bots together; clients choose which to show. */
export const BotListResult = Schema.Struct({
  bots: ForwardCompatibleArray(Bot),
});
export type BotListResult = typeof BotListResult.Type;

export const BotCreateInput = Schema.Struct({
  name: TrimmedNonEmptyString,
  /** Blank or missing becomes `DEFAULT_BOT_PURPOSE`. */
  purpose: Schema.optional(TrimmedString),
  /** Missing binds the bot to the scratch project. */
  projectId: Schema.optional(ProjectId),
  modelSelection: Schema.optional(ModelSelection),
  /** Missing keeps the zero-config path: tasks execute without a plan approval gate. */
  planGate: Schema.optional(Schema.Boolean),
});
export type BotCreateInput = typeof BotCreateInput.Type;

export const BotUpdateInput = Schema.Struct({
  id: BotId,
  name: Schema.optional(TrimmedNonEmptyString),
  /** Blank becomes `DEFAULT_BOT_PURPOSE`. */
  purpose: Schema.optional(TrimmedString),
  archived: Schema.optional(Schema.Boolean),
  /** Null clears the override; absent keeps it. */
  modelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  planGate: Schema.optional(Schema.Boolean),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotMutationResult = Schema.Struct({
  bot: Bot,
});
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotTaskListInput = Schema.Struct({
  /** Present scopes the answer to one bot; absent answers every bot's tasks, for the sidebar roster. */
  botId: Schema.optional(BotId),
});
export type BotTaskListInput = typeof BotTaskListInput.Type;

/** Every task of the bot in ordinal order, queue first and history after. */
export const BotTaskListResult = Schema.Struct({
  tasks: ForwardCompatibleArray(BotTask),
});
export type BotTaskListResult = typeof BotTaskListResult.Type;

/** The bots roster and every bot's tasks in one frame: what the workspace sidebar and the
 * conversation render, refreshed as a unit so the two never disagree about a task's state. */
export const BotSubscriptionSnapshot = Schema.Struct({
  bots: ForwardCompatibleArray(Bot),
  tasks: ForwardCompatibleArray(BotTask),
});
export type BotSubscriptionSnapshot = typeof BotSubscriptionSnapshot.Type;

export const BotTaskEnqueueInput = Schema.Struct({
  botId: BotId,
  prompt: TrimmedNonEmptyString,
  /** Absent means `task`, so older clients keep their tracked-work behavior. */
  kind: Schema.optional(BotTaskKind),
});
export type BotTaskEnqueueInput = typeof BotTaskEnqueueInput.Type;

export const BotTaskCancelInput = Schema.Struct({
  id: BotTaskId,
});
export type BotTaskCancelInput = typeof BotTaskCancelInput.Type;

export const BotTaskApproveInput = Schema.Struct({
  id: BotTaskId,
  /** Owner edits replace the stored plan before the execution turn is dispatched. */
  plan: Schema.optional(BotPlanText),
});
export type BotTaskApproveInput = typeof BotTaskApproveInput.Type;

export const BotTaskRejectInput = Schema.Struct({
  id: BotTaskId,
});
export type BotTaskRejectInput = typeof BotTaskRejectInput.Type;

export const BotTaskMutationResult = Schema.Struct({
  task: BotTask,
});
export type BotTaskMutationResult = typeof BotTaskMutationResult.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  message: Schema.String,
  botId: Schema.optional(BotId),
  taskId: Schema.optional(BotTaskId),
  cause: Schema.optional(Schema.Defect()),
}) {}
