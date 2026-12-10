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
import { CompletionOutcome, CompletionReceipt } from "./harness.ts";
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
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
});
export type Bot = typeof Bot.Type;

export const BotTaskStatus = Schema.Literals(["queued", "active", "done", "failed", "cancelled"]);
export type BotTaskStatus = typeof BotTaskStatus.Type;

export const BotTask = Schema.Struct({
  id: BotTaskId,
  botId: BotId,
  /** Per-bot sequence the queue orders by. Never reused: a cancelled task keeps its place in history. */
  ordinal: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  prompt: TrimmedNonEmptyString,
  status: BotTaskStatus,
  /** The thread the task runs in once dispatched; null while it waits in the queue. */
  threadId: Schema.NullOr(ThreadId),
  /** The server-recorded task outcome; null until the task reaches a terminal queue state. */
  outcome: OmittedWhenNull(CompletionOutcome),
  /** The validated completion receipt when the agent produced one. */
  outcomeDetail: OmittedWhenNull(CompletionReceipt),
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
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotMutationResult = Schema.Struct({
  bot: Bot,
});
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotTaskListInput = Schema.Struct({
  botId: BotId,
});
export type BotTaskListInput = typeof BotTaskListInput.Type;

/** Every task of the bot in ordinal order, queue first and history after. */
export const BotTaskListResult = Schema.Struct({
  tasks: ForwardCompatibleArray(BotTask),
});
export type BotTaskListResult = typeof BotTaskListResult.Type;

export const BotTaskEnqueueInput = Schema.Struct({
  botId: BotId,
  prompt: TrimmedNonEmptyString,
});
export type BotTaskEnqueueInput = typeof BotTaskEnqueueInput.Type;

export const BotTaskCancelInput = Schema.Struct({
  id: BotTaskId,
});
export type BotTaskCancelInput = typeof BotTaskCancelInput.Type;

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
