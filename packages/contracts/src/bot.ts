import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  OmittedWhenNull,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";
import { BOT_PLAN_MAX_LENGTH, CompletionOutcome, CompletionReceipt } from "./harness.ts";
import {
  ChatFileAttachment,
  ChatImageAttachment,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
} from "./chatAttachment.ts";
import { OrchestrationV2ProviderFailure } from "./providerFailure.ts";
import { IntentCheck } from "./intentCheck.ts";
import { ModelSelection } from "./modelSelection.ts";
import { RuntimeMode } from "./providerPolicy.ts";
import {
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  ScheduledTaskFixedTimeSchedule,
  ScheduledTaskOnceSchedule,
} from "./scheduleKinds.ts";

export const BotId = TrimmedNonEmptyString.pipe(Schema.brand("BotId"));
export type BotId = typeof BotId.Type;

export const BotTaskId = TrimmedNonEmptyString.pipe(Schema.brand("BotTaskId"));
export type BotTaskId = typeof BotTaskId.Type;

/** Blank or missing purposes fall back to this, so a bot always carries instructions. */
export const DEFAULT_BOT_PURPOSE = "General-purpose assistant";

/** The hue of each character the app can show (`botCharacters.ts`), so a new bot gets a face of its own. */
export const BOT_CHARACTER_HUES = [
  223, 21, 142, 258, 331, 37, 201, 47, 4, 26, 173, 273, 216, 230, 31, 224, 222, 20, 42, 5, 200,
] as const;

export const BotAvatarHue = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 359 }));

/**
 * `chief` stands over every project, one active in all, and lives in the scratch project. `master`
 * leads one project, one active in each, and owners read it as the project's captain. The rest are
 * `teammate`s, and so are rows predating roles.
 */
export const BotRole = Schema.Literals(["chief", "master", "teammate"]);
export type BotRole = typeof BotRole.Type;

/**
 * How often a bot looks around. The presets are wall-clock hour lists, not rolling intervals:
 * nothing scans at night, and a scan owed while the server slept does not catch up — the bot
 * simply looks at the next waking slot.
 */
export const BotLookAroundEvery = Schema.Literals([
  "every-4h",
  "every-2h",
  "twice-daily",
  "mornings",
]);
export type BotLookAroundEvery = typeof BotLookAroundEvery.Type;

/** The owner's focus hint stays short enough to read as one glance at the top of a scan prompt. */
const BOT_LOOK_AROUND_FOCUS_MAX_LENGTH = 500;

/** What the owner controls about a bot's look-around; the server owns the bookkeeping. */
export const BotLookAroundSettings = Schema.Struct({
  enabled: Schema.Boolean,
  every: BotLookAroundEvery,
  weekdaysOnly: Schema.Boolean,
  /** What to look for, in the owner's words; empty means anything waiting on them. */
  focus: Schema.String.check(Schema.isMaxLength(BOT_LOOK_AROUND_FOCUS_MAX_LENGTH)),
});
export type BotLookAroundSettings = typeof BotLookAroundSettings.Type;

/**
 * A bot's periodic read-only scan. Off by default: looking around spends tokens on a schedule,
 * so it starts only when the owner asks. `lastRunAt`/`nextRunAt` are server bookkeeping —
 * updates carry only the settings fields and never rewrite them.
 */
export const BotLookAround = Schema.Struct({
  ...BotLookAroundSettings.fields,
  lastRunAt: Schema.NullOr(IsoDateTime),
  nextRunAt: Schema.NullOr(IsoDateTime),
});
export type BotLookAround = typeof BotLookAround.Type;

/** Bots predating look-around read as off with the default cadence, which is the safe side. */
export const BOT_LOOK_AROUND_DEFAULT: BotLookAround = {
  enabled: false,
  every: "every-4h",
  weekdaysOnly: true,
  focus: "",
  lastRunAt: null,
  nextRunAt: null,
};

const BOT_SWARM_ROUTE_ID_MAX_LENGTH = 64;
const BOT_SWARM_ROUTE_LABEL_MAX_LENGTH = 80;
const BOT_SWARM_ROUTE_DESCRIPTION_MAX_LENGTH = 240;
const BOT_SWARM_ROUTES_MAX_COUNT = 16;

/** Safe slug identifying a per-job model/pool/chain route inside a master swarm. */
export const BotSwarmRouteId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(BOT_SWARM_ROUTE_ID_MAX_LENGTH),
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/),
);
export type BotSwarmRouteId = typeof BotSwarmRouteId.Type;

/** One explicit role/profile route a master bot exposes to its swarm planner. */
export const BotSwarmRoute = Schema.Struct({
  id: BotSwarmRouteId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_SWARM_ROUTE_LABEL_MAX_LENGTH)),
  description: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_SWARM_ROUTE_DESCRIPTION_MAX_LENGTH)),
  ),
  modelSelection: ModelSelection,
});
export type BotSwarmRoute = typeof BotSwarmRoute.Type;

export const BotSwarmRoutes = Schema.Array(BotSwarmRoute).check(
  Schema.isMaxLength(BOT_SWARM_ROUTES_MAX_COUNT),
);
export type BotSwarmRoutes = typeof BotSwarmRoutes.Type;

export const Bot = Schema.Struct({
  id: BotId,
  name: TrimmedNonEmptyString,
  purpose: TrimmedNonEmptyString,
  avatarSeed: TrimmedNonEmptyString,
  avatarHue: BotAvatarHue,
  projectId: ProjectId,
  role: BotRole.pipe(Schema.withDecodingDefault(Effect.succeed("teammate" as const))),
  /**
   * Where the bot's work runs when set: a concrete account, or a pool or chain through
   * the selection's own fields. Null rides the project and thread defaults at dispatch.
   */
  modelSelection: Schema.NullOr(ModelSelection),
  /**
   * Where the fresh-thread reviewer runs when the review gate is on. Null keeps the writer task's
   * frozen selection; a set value is pinned exactly rather than falling back to another account.
   * The key is structurally optional for pre-upgrade fixtures while decoding still fills null.
   */
  reviewModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /**
   * Explicit per-job model/pool/chain routes offered to the master-swarm planner.
   * Structurally optional for pre-upgrade fixtures while decoding still fills an empty list.
   */
  swarmRoutes: Schema.optionalKey(BotSwarmRoutes).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Opt-in gate: tasks must win owner approval of their plan before execution. */
  planGate: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  reviewGate: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** How far the bot may go, in conversation and in work, before a human approves each step. */
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed("full-access" as const))),
  lookAround: BotLookAround.pipe(
    Schema.withDecodingDefault(Effect.succeed(BOT_LOOK_AROUND_DEFAULT)),
  ),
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
  "reviewing",
  "done",
  "failed",
  "cancelled",
]);
export type BotTaskStatus = typeof BotTaskStatus.Type;

export const BotPlanText = TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_PLAN_MAX_LENGTH));
export type BotPlanText = typeof BotPlanText.Type;

/**
 * Newly uploaded images or files a task carries durably once enqueued. Optional so task rows and
 * requests written before attachments existed keep decoding.
 */
export const BotTaskAttachments = Schema.Array(
  Schema.Union([ChatImageAttachment, ChatFileAttachment]),
).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS));
export type BotTaskAttachments = typeof BotTaskAttachments.Type;

/**
 * `chat` is a plain exchange with the bot — no plan, no completion receipt. `task` is assigned
 * work the queue tracks end to end. Rows and requests predating the split mean `task`.
 */
export const BotTaskKind = Schema.Literals(["chat", "task", "review"]);
export type BotTaskKind = typeof BotTaskKind.Type;

export const BotRoutineId = TrimmedNonEmptyString.pipe(Schema.brand("BotRoutineId"));
export type BotRoutineId = typeof BotRoutineId.Type;

/** Who stopped a piece of work together with everything it had handed on. */
export const BotTaskStop = Schema.Struct({
  /** The bot's turn that did it. Null when the owner did. */
  byTaskId: Schema.NullOr(BotTaskId),
  reason: Schema.NullOr(Schema.String),
});
export type BotTaskStop = typeof BotTaskStop.Type;

export const BotTask = Schema.Struct({
  id: BotTaskId,
  botId: BotId,
  /** Per-bot sequence the queue orders by. Never reused: a cancelled task keeps its place in history. */
  ordinal: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  prompt: TrimmedNonEmptyString,
  attachments: Schema.optionalKey(BotTaskAttachments),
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
  /**
   * The bot's last words without the receipt block, captured so the conversation reads without the
   * thread. Work that was stopped or failed keeps what it had said. Null when it said nothing.
   */
  replyExcerpt: OmittedWhenNull(Schema.String),
  /**
   * The structured failure when the turn itself failed or never began; null for every other ending.
   * On a queued or active task, what it waits to get past: the server tries again by itself.
   */
  failureDetail: OmittedWhenNull(OrchestrationV2ProviderFailure),
  /** Answers the open question of this task; absent for every prompt that is not a reply. */
  replyToTaskId: Schema.optionalKey(BotTaskId),
  /**
   * The task in another bot that delegated this one. Its completion makes the server report the
   * outcome back to the delegating bot, so delegated work never silently disappears.
   */
  delegatedByTaskId: Schema.optionalKey(BotTaskId),
  /**
   * The delegated task this one reports on. Reports are server-written into the delegating bot's
   * queue; they never chain further reports, which keeps bot-to-bot exchange free of ping-pong.
   */
  reportForTaskId: Schema.optionalKey(BotTaskId),
  /** On a report: sent in the middle of that work, which goes on. The one at its end still comes. */
  interim: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The bot's model setting frozen at enqueue, so a later settings change never rewrites the
   * account a queued or waiting task runs on. Absent on rows predating the freeze; those keep
   * reading the bot's live setting. JSON null means the owner chose Automatic.
   */
  modelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  /** Revision cycles the review gate sent this task through; reviews never loop forever. */
  reviewRound: Schema.Int.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  /** The finished task this review inspects; set only on rows of kind 'review'. */
  reviewForTaskId: Schema.optionalKey(BotTaskId),
  /**
   * The work another bot assigned here that this turn carries on: a report on what the bot handed
   * further down, the owner's answer along the way, or what the assigning bot adds to it
   * (`delegatedByTaskId` is set too). The assigning bot hears back once nothing of it is left.
   */
  continuesTaskId: Schema.optionalKey(BotTaskId),
  /**
   * The turn of the same bot that read this one along with its own: all that waited on one job goes
   * into one turn, and what is added to work at hand into the turn that runs. It has none itself.
   */
  joinedTaskId: Schema.optionalKey(BotTaskId),
  /** The routine this is a run of: its prompt is a standing instruction, not something just said. */
  routineId: Schema.optionalKey(BotRoutineId),
  /** Absent when Stop ended only this turn. Work that was over keeps its status beside it. */
  stop: Schema.optionalKey(BotTaskStop),
  createdAt: IsoDateTime,
  /** When execution actually began — the claim moment, not the enqueue. Null while queued, when it never began and on rows predating the column. */
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
});
export type BotTask = typeof BotTask.Type;

/**
 * Recurring work scheduled for one bot, by its owner or by a bot. Firing enqueues the instruction
 * into the bot's own task queue, so a run rides the bot's serial slot, model freeze, and plan gate
 * like any other assigned task. Webhooks stay scheduled-task-only: a routine is time-driven by
 * definition.
 */
export const BotRoutineSchedule = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("interval"),
    everyMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_SCHEDULED_TASK_INTERVAL_MS)),
  }),
  ScheduledTaskFixedTimeSchedule,
  ScheduledTaskOnceSchedule,
]);
export type BotRoutineSchedule = typeof BotRoutineSchedule.Type;

/**
 * `running` is absent unlike scheduled tasks: the fire itself only enqueues, which is atomic
 * enough that a crash either loses the run or records it, never strands one mid-dispatch.
 */
export const BotRoutineRunStatus = Schema.Literals(["never", "succeeded", "failed"]);
export type BotRoutineRunStatus = typeof BotRoutineRunStatus.Type;

export const BotRoutine = Schema.Struct({
  id: BotRoutineId,
  botId: BotId,
  name: TrimmedNonEmptyString,
  instruction: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  schedule: BotRoutineSchedule,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  nextRunAt: Schema.NullOr(IsoDateTime),
  lastRunAt: Schema.NullOr(IsoDateTime),
  lastRunStatus: BotRoutineRunStatus,
  lastRunError: Schema.NullOr(Schema.String),
  runCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  /** The turn in which a bot last set this up or changed it, where the chat shows it. */
  changedInTaskId: Schema.optionalKey(BotTaskId),
  /** A bot wrote the instruction, so that a run of it never counts as the owner's own words. */
  writtenByBot: Schema.optionalKey(Schema.Boolean),
});
export type BotRoutine = typeof BotRoutine.Type;

export const BotRoutineUpsertInput = Schema.Struct({
  /** Absent creates; present edits the routine with this id. */
  id: Schema.optional(BotRoutineId),
  botId: BotId,
  name: TrimmedNonEmptyString,
  instruction: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
  schedule: BotRoutineSchedule,
});
export type BotRoutineUpsertInput = typeof BotRoutineUpsertInput.Type;

export const BotRoutineSetEnabledInput = Schema.Struct({
  id: BotRoutineId,
  enabled: Schema.Boolean,
});
export type BotRoutineSetEnabledInput = typeof BotRoutineSetEnabledInput.Type;

export const BotRoutineDeleteInput = Schema.Struct({
  id: BotRoutineId,
});
export type BotRoutineDeleteInput = typeof BotRoutineDeleteInput.Type;

export const BotRoutineRunNowInput = Schema.Struct({
  id: BotRoutineId,
});
export type BotRoutineRunNowInput = typeof BotRoutineRunNowInput.Type;

export const BotRoutineMutationResult = Schema.Struct({
  routine: BotRoutine,
});
export type BotRoutineMutationResult = typeof BotRoutineMutationResult.Type;

export const BotRoutineDeleteResult = Schema.Struct({
  id: BotRoutineId,
});
export type BotRoutineDeleteResult = typeof BotRoutineDeleteResult.Type;

export const BotSuggestionId = TrimmedNonEmptyString.pipe(Schema.brand("BotSuggestionId"));
export type BotSuggestionId = typeof BotSuggestionId.Type;

/** One scan writes at most this many; the list stays a glance, not a backlog. */
export const BOT_SUGGESTIONS_PER_SCAN = 5;
export const BOT_SUGGESTION_TITLE_MAX_LENGTH = 80;
export const BOT_SUGGESTION_WHY_MAX_LENGTH = 400;
export const BOT_SUGGESTION_ASK_MAX_LENGTH = 2000;

/** A team the owner decides on at once: three projects with a captain and three bots each. */
export const BOT_TEAM_MAX = 12;
/** What the owner can approve of a bot's character, its memory and one skill. */
export const BOT_SOUL_LIMIT = 4_000;
export const BOT_MEMORY_LIMIT = 4_000;
export const BOT_SKILL_LIMIT = 12_000;

/** One bot of a proposed team, as the owner sees it before it exists. */
export const BotHireMember = Schema.Struct({
  name: TrimmedNonEmptyString,
  purpose: TrimmedNonEmptyString,
  projectId: ProjectId,
  /** Null rides the project and environment defaults, as for any bot. */
  modelSelection: Schema.NullOr(ModelSelection),
  /** Its first SOUL.md; blank when the request came without one. */
  soul: Schema.String,
  /** Why this AI suits it, in one sentence; blank when the request gave none. */
  reason: Schema.String,
  /** Absent leaves the face to the server. */
  avatarHue: Schema.optionalKey(BotAvatarHue),
  /** Absent gives it the mode of the bot that asks. */
  runtimeMode: Schema.optionalKey(RuntimeMode),
});
export type BotHireMember = typeof BotHireMember.Type;

/**
 * The bots a chief or a captain asks the owner for. The fields beside `members` describe the
 * first of them, or all in words, for clients and rows that know one bot per request.
 */
export const BotHire = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_SUGGESTION_TITLE_MAX_LENGTH)),
  purpose: TrimmedNonEmptyString,
  projectId: ProjectId,
  /** Null rides the project and environment defaults, as for any bot. */
  modelSelection: Schema.NullOr(ModelSelection),
  /** The work it is wanted for, which goes on once the owner has decided. */
  forTaskId: BotTaskId,
  /** In the order they are made: the first of a project without a captain becomes its captain. */
  members: Schema.optionalKey(Schema.Array(BotHireMember)),
});
export type BotHire = typeof BotHire.Type;

export const hireMembers = (hire: BotHire): ReadonlyArray<BotHireMember> =>
  hire.members ?? [
    {
      name: hire.name,
      purpose: hire.purpose,
      projectId: hire.projectId,
      modelSelection: hire.modelSelection,
      soul: "",
      reason: "",
    },
  ];

/** What a bot keeps between turns: its character, what it knows, and ways of working. */
export const BotFileKind = Schema.Literals(["soul", "memory", "skill"]);
export type BotFileKind = typeof BotFileKind.Type;

export const BotSkillName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[a-z0-9]+(-[a-z0-9]+)*$/),
);

/** A change to one of a bot's files that the owner decides on. */
export const BotLearn = Schema.Struct({
  file: BotFileKind,
  /** Set when `file` is a skill. */
  skill: Schema.optionalKey(BotSkillName),
  /** The exact text that goes; null when text is only added. Without a limit: one long row must not fail the whole list. */
  before: Schema.NullOr(Schema.String),
  /** The text that comes; null when text is only removed. */
  after: Schema.NullOr(Schema.String),
  /** The turn it came from; null for a change found on disk. */
  forTaskId: Schema.NullOr(BotTaskId),
  /** Found in the file, not proposed: the bot does not use it before the owner has approved. */
  outside: Schema.optionalKey(Schema.Boolean),
  /** An outside change that stood in the file before Stego first asked about such changes. */
  earlier: Schema.optionalKey(Schema.Boolean),
  /** An outside change that looks like a hidden instruction or a secret. */
  suspicious: Schema.optionalKey(Schema.Boolean),
});
export type BotLearn = typeof BotLearn.Type;

/** A way of working the owner approved, as lists show it. */
export const BotSkill = Schema.Struct({
  botId: BotId,
  name: BotSkillName,
  description: Schema.String,
  updatedAt: IsoDateTime,
});
export type BotSkill = typeof BotSkill.Type;

/**
 * `pending` waits on the owner on the home surface. `started` became a real task in the bot's
 * queue; `dismissed` is the owner's never-again, which every later scan prompt is told. Both
 * leave the home list — the work itself is tracked by the task, not the suggestion.
 */
export const BotSuggestionStatus = Schema.Literals(["pending", "started", "dismissed"]);
export type BotSuggestionStatus = typeof BotSuggestionStatus.Type;

/** One next step a look-around scan noticed, as the owner acts on it. */
export const BotSuggestion = Schema.Struct({
  id: BotSuggestionId,
  botId: BotId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_SUGGESTION_TITLE_MAX_LENGTH)),
  /** One sentence on why now. */
  why: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_SUGGESTION_WHY_MAX_LENGTH)),
  /** The message Start puts in the bot's queue, written as the owner. */
  ask: TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_SUGGESTION_ASK_MAX_LENGTH)),
  /** The issue or pull request it is about, when the scan named one. */
  link: Schema.NullOr(Schema.String),
  /** Set when this asks for new bots: Start makes them, and either answer goes back to `botId`. */
  hire: Schema.optionalKey(BotHire),
  /** Set when this changes what the bot keeps: Start saves it and no turn follows. */
  learn: Schema.optionalKey(BotLearn),
  status: BotSuggestionStatus,
  createdAt: IsoDateTime,
  decidedAt: Schema.NullOr(IsoDateTime),
});
export type BotSuggestion = typeof BotSuggestion.Type;

const BotSuggestionMessage = TrimmedNonEmptyString.check(
  Schema.isMaxLength(BOT_SUGGESTION_ASK_MAX_LENGTH),
);

export const BotSuggestionStartInput = Schema.Struct({
  id: BotSuggestionId,
  /** The owner's answer to a bot that asked for a new one, in the owner's language. */
  message: Schema.optionalKey(BotSuggestionMessage),
  /** The team as the owner left it: edited, without the ones taken out. Absent makes it as proposed. */
  members: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ...BotHireMember.fields,
        name: BotHireMember.fields.name.check(Schema.isMaxLength(BOT_SUGGESTION_TITLE_MAX_LENGTH)),
        purpose: BotHireMember.fields.purpose.check(Schema.isMaxLength(2_000)),
        soul: Schema.String.check(Schema.isMaxLength(BOT_SOUL_LIMIT)),
      }),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(BOT_TEAM_MAX)),
  ),
  /** What the bot keeps, in the owner's wording. Absent keeps the proposed one. */
  text: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(BOT_SKILL_LIMIT))),
});
export type BotSuggestionStartInput = typeof BotSuggestionStartInput.Type;

export const BotSuggestionDismissInput = Schema.Struct({
  id: BotSuggestionId,
  message: Schema.optionalKey(BotSuggestionMessage),
});
export type BotSuggestionDismissInput = typeof BotSuggestionDismissInput.Type;

export const BotSuggestionMutationResult = Schema.Struct({
  suggestion: BotSuggestion,
});
export type BotSuggestionMutationResult = typeof BotSuggestionMutationResult.Type;

export const BotLookAroundRunNowInput = Schema.Struct({
  botId: BotId,
});
export type BotLookAroundRunNowInput = typeof BotLookAroundRunNowInput.Type;

/** The scan runs in the background; asking only means it started. */
export const BotLookAroundRunNowResult = Schema.Struct({
  started: Schema.Boolean,
});
export type BotLookAroundRunNowResult = typeof BotLookAroundRunNowResult.Type;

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
  /** Missing or null keeps each review on the writer task's frozen selection. */
  reviewModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  /** Explicit per-job model/pool/chain routes for master-swarm planning. */
  swarmRoutes: Schema.optional(BotSwarmRoutes),
  /** Missing keeps the zero-config path: tasks execute without a plan approval gate. */
  planGate: Schema.optional(Schema.Boolean),
  /** Missing completes work without a fresh-thread review verdict. */
  reviewGate: Schema.optional(Schema.Boolean),
  /** Missing means full access. */
  runtimeMode: Schema.optional(RuntimeMode),
  /** Omit on creation to let the server pick a hue. */
  avatarHue: Schema.optional(BotAvatarHue),
  /** Absent makes it the captain of a project without one, and a teammate otherwise. */
  role: Schema.optional(BotRole),
  /** Gives it the character, memory and skills of this bot, and its gates and mode where they are missing here. */
  copyOf: Schema.optional(BotId),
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
  /** Null restores same-model reviews; absent keeps the current review override. */
  reviewModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  /** Replaces the bot's explicit master-swarm job routes; absent keeps the current list. */
  swarmRoutes: Schema.optional(BotSwarmRoutes),
  planGate: Schema.optional(Schema.Boolean),
  reviewGate: Schema.optional(Schema.Boolean),
  runtimeMode: Schema.optional(RuntimeMode),
  /** Only the settings fields; the bookkeeping the server owns is never part of an update. */
  lookAround: Schema.optional(BotLookAroundSettings),
  avatarHue: Schema.optional(BotAvatarHue),
  /** Whoever sits in the seat this takes gets the place the bot leaves, in the same write. */
  role: Schema.optional(BotRole),
  /** Moves the bot. Without a role it takes the captain's seat there only if that is free. */
  projectId: Schema.optional(ProjectId),
});
export type BotUpdateInput = typeof BotUpdateInput.Type;

export const BotMutationResult = Schema.Struct({
  bot: Bot,
  /** Whose place changed along with it: who gave up the seat, or who took over the team it left. */
  alsoMoved: Schema.optionalKey(Bot),
});
export type BotMutationResult = typeof BotMutationResult.Type;

export const BotDeleteInput = Schema.Struct({
  id: BotId,
});
export type BotDeleteInput = typeof BotDeleteInput.Type;

export const BotDeleteResult = Schema.Struct({
  id: BotId,
  /** Who took over the team it led. */
  alsoMoved: Schema.optionalKey(Bot),
});
export type BotDeleteResult = typeof BotDeleteResult.Type;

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
  /** When requested, later frames upsert tasks by id. A full frame replaces history. */
  taskChanges: Schema.optional(Schema.Boolean),
  /** Absent on servers predating routines; reads as empty there. */
  routines: Schema.optional(ForwardCompatibleArray(BotRoutine)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** Pending suggestions only: started work shows as the task it became, dismissed is history. */
  suggestions: Schema.optional(ForwardCompatibleArray(BotSuggestion)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  /** The newest approved changes to what the bots keep. Apart from `suggestions`, where older clients would list them as open. */
  learned: Schema.optional(ForwardCompatibleArray(BotSuggestion)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  skills: Schema.optional(ForwardCompatibleArray(BotSkill)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type BotSubscriptionSnapshot = typeof BotSubscriptionSnapshot.Type;

export function applyBotTaskChanges(
  previous: BotSubscriptionSnapshot | undefined,
  frame: BotSubscriptionSnapshot,
): BotSubscriptionSnapshot {
  if (!frame.taskChanges || !previous) return frame;
  const { taskChanges: _, ...snapshot } = frame;
  if (frame.tasks.length === 0) return { ...snapshot, tasks: previous.tasks };
  const updates = new Map(frame.tasks.map((task) => [task.id, task]));
  const tasks = previous.tasks.map((task) => {
    const next = updates.get(task.id);
    updates.delete(task.id);
    return next ?? task;
  });
  if (updates.size > 0) {
    tasks.push(...updates.values());
    tasks.sort((a, b) =>
      a.botId === b.botId ? a.ordinal - b.ordinal : a.botId < b.botId ? -1 : 1,
    );
  }
  return { ...snapshot, tasks };
}

export const BotTaskEnqueueInput = Schema.Struct({
  botId: BotId,
  prompt: TrimmedNonEmptyString,
  /** Absent means `task`, so older clients keep their tracked-work behavior. Reviews are server-written only. */
  kind: Schema.optional(Schema.Literals(["chat", "task"])),
  /** Newly uploaded pending attachments the server claims durably for the task. */
  attachments: Schema.optionalKey(BotTaskAttachments),
  /** Promoting one of the bot's own chat messages reuses that task's attachments instead of claiming. */
  sourceChatTaskId: Schema.optionalKey(BotTaskId),
  /** Answers the open question of this exact waiting task; the queue keeps it one FIFO row. */
  replyToTaskId: Schema.optionalKey(BotTaskId),
  /** Absent means the environment's `intentCheckMode`. */
  intentCheck: Schema.optionalKey(IntentCheck),
});
export type BotTaskEnqueueInput = typeof BotTaskEnqueueInput.Type;

export const BotTaskCancelInput = Schema.Struct({
  id: BotTaskId,
});
export type BotTaskCancelInput = typeof BotTaskCancelInput.Type;

/** Stops what a bot does, all it has in line and what it handed on to other bots. */
export const BotStopInput = Schema.Struct({
  id: BotId,
  /** Any turn of one of its jobs: only that job stops, with what it handed on. Of the master only the turn. */
  taskId: Schema.optionalKey(BotTaskId),
});
export type BotStopInput = typeof BotStopInput.Type;

export const BotStopResult = Schema.Struct({
  /** How many turns that reached, of this bot and of others. None when it was over already. */
  stopped: NonNegativeInt,
});
export type BotStopResult = typeof BotStopResult.Type;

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

/**
 * Token usage the bot's own turns consumed, summed from the orchestration projection — every
 * turn in a thread the bot owns. Cached input is part of input, not on top of it.
 */
export const BotUsageTotals = Schema.Struct({
  inputTokens: NonNegativeInt,
  cachedInputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  reasoningTokens: NonNegativeInt,
  turnCount: NonNegativeInt,
  /** Turns whose provider never reported usage — token totals above knowingly miss them. */
  unreportedTurnCount: NonNegativeInt,
});
export type BotUsageTotals = typeof BotUsageTotals.Type;

export const BotUsageSummary = Schema.Struct({
  botId: BotId,
  /** IANA zone the day buckets were cut in — the asking client's, or the server's when absent. */
  timeZone: Schema.String,
  /** Today so far in that zone. */
  today: BotUsageTotals,
  /** Rolling last seven days including today. */
  last7Days: BotUsageTotals,
  allTime: BotUsageTotals,
});
export type BotUsageSummary = typeof BotUsageSummary.Type;

export const BotUsageInput = Schema.Struct({
  botId: BotId,
  timeZone: Schema.optional(Schema.String),
});
export type BotUsageInput = typeof BotUsageInput.Type;

/**
 * One task's burn: the turns inside its execution window. Null is the absence of a
 * measurement — never a zero. Cost re-prices at read time, so overrides apply; wall time
 * excludes the queue wait.
 */
export const BotTaskUsage = Schema.Struct({
  taskId: BotTaskId,
  /** The task's own words so the row reads standalone — clients do not cross-join the queue. */
  prompt: Schema.String,
  /** Null while the task still runs; the row's wall clock and ordering anchor. */
  completedAt: Schema.NullOr(IsoDateTime),
  inputTokens: Schema.NullOr(NonNegativeInt),
  outputTokens: Schema.NullOr(NonNegativeInt),
  cachedInputTokens: NonNegativeInt,
  reasoningTokens: NonNegativeInt,
  costUsd: Schema.NullOr(Schema.Number),
  turnCount: NonNegativeInt,
  unreportedTurnCount: NonNegativeInt,
  wallMs: Schema.NullOr(Schema.Number),
});
export type BotTaskUsage = typeof BotTaskUsage.Type;

export const BotUsageResult = Schema.Struct({
  usage: BotUsageSummary,
  /** Per-task burn keyed by the queue's own ids, newest task first. Tasks that never started have no row. */
  tasks: Schema.Array(BotTaskUsage),
});
export type BotUsageResult = typeof BotUsageResult.Type;

export const BotUsageBoardInput = Schema.Struct({
  timeZone: Schema.optional(Schema.String),
  /** How far back to count, 14 when absent. Servers predating it know only 14. */
  days: Schema.optional(Schema.Literals([14, 30])),
});
export type BotUsageBoardInput = typeof BotUsageBoardInput.Type;

/**
 * One calendar day across every bot. costUsd sums only the turns whose model has a rate —
 * unratedTurnCount is the honest remainder, never folded in as zero. Wall time is the tasks
 * started that day, queue wait excluded.
 */
export const BotUsageBoardDay = Schema.Struct({
  day: Schema.String,
  costUsd: Schema.Number,
  unratedTurnCount: NonNegativeInt,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  unreportedTurnCount: NonNegativeInt,
  wallMs: Schema.Number,
  taskCount: NonNegativeInt,
});
export type BotUsageBoardDay = typeof BotUsageBoardDay.Type;

/** One bot's burn inside the board window, for the ranking row. */
export const BotUsageBoardBot = Schema.Struct({
  botId: BotId,
  costUsd: Schema.Number,
  unratedTurnCount: NonNegativeInt,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  unreportedTurnCount: NonNegativeInt,
  turnCount: NonNegativeInt,
  wallMs: Schema.Number,
  taskCount: NonNegativeInt,
  /** Only the days the bot worked, oldest first. Empty on servers that do not split them. */
  days: Schema.Array(BotUsageBoardDay).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type BotUsageBoardBot = typeof BotUsageBoardBot.Type;

export const BotUsageBoardResult = Schema.Struct({
  /** IANA zone the day buckets were cut in — the asking client's, or the server's when absent. */
  timeZone: Schema.String,
  /** Trailing window of calendar days, oldest first — empty days included so the chart reads as a timeline. */
  days: Schema.Array(BotUsageBoardDay),
  /** Every bot with any burn in the window, most expensive first. */
  bots: Schema.Array(BotUsageBoardBot),
});
export type BotUsageBoardResult = typeof BotUsageBoardResult.Type;

/** Owner edits stay human-sized. */
const BOT_FILE_MAX_LENGTH = 100_000;

export const BotFileReadInput = Schema.Struct({
  id: BotId,
  file: BotFileKind,
  /** Which skill, when `file` is one. */
  skill: Schema.optionalKey(BotSkillName),
});
export type BotFileReadInput = typeof BotFileReadInput.Type;

export const BotFileReadResult = Schema.Struct({
  /** The decoded file text; the seeded starter when the bot has never run yet. */
  content: Schema.String,
});
export type BotFileReadResult = typeof BotFileReadResult.Type;

export const BotFileWriteInput = Schema.Struct({
  id: BotId,
  file: BotFileKind,
  /** Which skill, when `file` is one. An emptied skill is deleted. */
  skill: Schema.optionalKey(BotSkillName),
  content: Schema.String.check(Schema.isMaxLength(BOT_FILE_MAX_LENGTH)),
  /**
   * The text the editor loaded, when it loaded one: a write whose base no longer matches the
   * disk means the bot (or another editor) changed the file underneath, and the write is
   * refused as a conflict instead of silently losing one side. Absent forces the write.
   */
  baseContent: Schema.optionalKey(Schema.String),
});
export type BotFileWriteInput = typeof BotFileWriteInput.Type;

export const BotFileWriteResult = Schema.Struct({
  conflict: Schema.Boolean,
});
export type BotFileWriteResult = typeof BotFileWriteResult.Type;

export class BotError extends Schema.TaggedError<BotError>()("BotError", {
  message: Schema.String,
  botId: Schema.optional(BotId),
  taskId: Schema.optional(BotTaskId),
  /**
   * `busy`: `botId` has work to finish before it can leave its project, or a swarm to stop before it
   * can go. `away`: before it can go, a linked environment has to stop a part of its work.
   */
  reason: Schema.optional(Schema.Literals(["busy", "away"])),
  cause: Schema.optional(Schema.Defect()),
}) {}
