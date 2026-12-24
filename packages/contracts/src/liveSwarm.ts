// A live swarm: a master bot leads a team of members, each in its own thread on any engine, and
// everyone talks on one board the server keeps and delivers.
import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { BotAvatarHue, BotId, BotTaskAttachments } from "./bot.ts";
import { ModelSelection } from "./modelSelection.ts";

export const LiveSwarmId = TrimmedNonEmptyString.pipe(Schema.brand("LiveSwarmId"));
export type LiveSwarmId = typeof LiveSwarmId.Type;

const LIVE_SWARM_GOAL_MAX_LENGTH = 20_000;
/** Long material belongs in a file the post names, so one post always fits one screen. */
export const LIVE_SWARM_POST_MAX_LENGTH = 6_000;
export const LIVE_SWARM_REPORT_MAX_LENGTH = 12_000;

/** The master's name on the board. Clients show the bot's own name instead. */
export const LIVE_SWARM_LEAD = "lead";
/** The person the bots work for. */
export const LIVE_SWARM_OWNER = "owner";
/** Every member who is still in the swarm. */
export const LIVE_SWARM_EVERYONE = "all";

/** What a member is called on the board, without its "@". Any script, so a Korean name works. */
const LIVE_SWARM_HANDLE_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,31}$/u;
export const LiveSwarmHandle = TrimmedNonEmptyString.check(
  Schema.isPattern(LIVE_SWARM_HANDLE_PATTERN),
);
export type LiveSwarmHandle = typeof LiveSwarmHandle.Type;

/**
 * `planning`: the master is still splitting the goal. `awaiting_approval`: the team is chosen and
 * waits for the owner. `stopped` is a pause the owner can lift; `done` is the master's own ending,
 * and a message from the owner reopens it too.
 */
export const LiveSwarmStatus = Schema.Literals([
  "planning",
  "awaiting_approval",
  "running",
  "stopped",
  "done",
  "failed",
]);
export type LiveSwarmStatus = typeof LiveSwarmStatus.Type;

/**
 * `planned` waits for the owner's approval, `starting` for its engine, `waiting` for a post and
 * uses no tokens. `needs_owner` is stuck on a permission or a question only a person can answer,
 * `paused` on a usage limit.
 */
export const LiveSwarmMemberState = Schema.Literals([
  "planned",
  "starting",
  "working",
  "waiting",
  "needs_owner",
  "paused",
  "failed",
  "retired",
]);
export type LiveSwarmMemberState = typeof LiveSwarmMemberState.Type;

export const LiveSwarmTaskState = Schema.Literals([
  "todo",
  "doing",
  "blocked",
  "review",
  "done",
  "dropped",
]);
export type LiveSwarmTaskState = typeof LiveSwarmTaskState.Type;

export const LiveSwarmPostKind = Schema.Literals([
  "goal",
  "brief",
  "message",
  "question",
  "report",
  "done",
  "notice",
]);
export type LiveSwarmPostKind = typeof LiveSwarmPostKind.Type;

/** What a member is doing this moment, from its engine's own activity. */
export const LiveSwarmActivity = Schema.Struct({
  kind: Schema.Literals(["thinking", "reading", "editing", "running", "searching", "tool"]),
  /** A file, a command or a tool's name; empty while thinking. */
  detail: Schema.String,
});
export type LiveSwarmActivity = typeof LiveSwarmActivity.Type;

export const LiveSwarmFileChange = Schema.Struct({
  path: Schema.String,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type LiveSwarmFileChange = typeof LiveSwarmFileChange.Type;

export const LiveSwarmMember = Schema.Struct({
  handle: LiveSwarmHandle,
  /** The bot behind the member: the master itself, or a teammate lent to the swarm. */
  botId: Schema.NullOr(BotId),
  /** The bot's name for the master and teammates, else the handle. */
  name: Schema.String,
  role: Schema.String,
  avatarSeed: Schema.String,
  avatarHue: BotAvatarHue,
  groupId: Schema.NullOr(Schema.String),
  modelSelection: ModelSelection,
  threadId: Schema.NullOr(ThreadId),
  state: LiveSwarmMemberState,
  stateSince: IsoDateTime,
  /** The engine's own words for a failed turn. */
  failure: Schema.NullOr(Schema.String),
  /** What keeps it from its next turn: enough others work already, or the computer is short of room. */
  heldBy: Schema.NullOr(Schema.Literals(["slot", "host"])),
  /** When it goes on by itself: at the end of a usage limit, or for another try after a failure. */
  resumesAt: Schema.NullOr(IsoDateTime),
  activity: Schema.NullOr(LiveSwarmActivity),
  /** The files only this member changes. Empty: it owns none and only reads. */
  paths: Schema.Array(Schema.String),
  files: Schema.Array(LiveSwarmFileChange),
  /** How its last turn ended, in its own words. */
  lastWords: Schema.NullOr(Schema.String),
  /** Every post up to this one has reached it. */
  seenSeq: NonNegativeInt,
  lastPostSeq: Schema.NullOr(NonNegativeInt),
  postCount: NonNegativeInt,
  turnCount: NonNegativeInt,
  workedMs: NonNegativeInt,
  inputTokens: NonNegativeInt,
  outputTokens: NonNegativeInt,
  joinedAt: IsoDateTime,
  retiredAt: Schema.NullOr(IsoDateTime),
});
export type LiveSwarmMember = typeof LiveSwarmMember.Type;

export const LiveSwarmGroup = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  about: Schema.String,
  position: NonNegativeInt,
});
export type LiveSwarmGroup = typeof LiveSwarmGroup.Type;

export const LiveSwarmTask = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  groupId: Schema.NullOr(Schema.String),
  owner: Schema.NullOr(LiveSwarmHandle),
  state: LiveSwarmTaskState,
  note: Schema.NullOr(Schema.String),
  /** Handles or task ids this task cannot go on without. */
  waitingOn: Schema.Array(Schema.String),
  position: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  doneAt: Schema.NullOr(IsoDateTime),
});
export type LiveSwarmTask = typeof LiveSwarmTask.Type;

/** What a `notice` says, so a client can tell it in the reader's language. */
export const LiveSwarmNotice = Schema.Struct({
  type: Schema.Literals([
    "turn_failed",
    "out_of_quota",
    "interrupted",
    "retired",
    "model_changed",
    "same_file",
    "unblocked",
    "stalled",
    // Many posts and nothing to show for them: the lead hears of it first, then the owner.
    "in_circles",
    "paused_in_circles",
  ]),
  handles: Schema.Array(LiveSwarmHandle),
  /**
   * The failure's words, the shared file, the new model, the task that can go on, or how many posts
   * came to nothing.
   */
  detail: Schema.NullOr(Schema.String),
  /** When a usage limit ends. */
  until: Schema.NullOr(IsoDateTime),
});
export type LiveSwarmNotice = typeof LiveSwarmNotice.Type;

export const LiveSwarmPost = Schema.Struct({
  /** Counts from 1 in each swarm; `#12` in a body means this. */
  seq: NonNegativeInt,
  /** `owner` for the person, a handle for a member, null for the server's own notices. */
  from: Schema.NullOr(Schema.String),
  /** Handles, `owner` or `all`. */
  to: Schema.Array(Schema.String),
  kind: LiveSwarmPostKind,
  body: Schema.String,
  refs: Schema.Array(NonNegativeInt),
  taskId: Schema.NullOr(Schema.String),
  notice: Schema.optional(LiveSwarmNotice),
  createdAt: IsoDateTime,
});
export type LiveSwarmPost = typeof LiveSwarmPost.Type;

/** One change of state, kept so the graph can be played back as it really went. */
export const LiveSwarmMoment = Schema.Struct({
  seq: NonNegativeInt,
  at: IsoDateTime,
  subject: Schema.Literals(["member", "task", "swarm"]),
  id: Schema.String,
  state: Schema.String,
});
export type LiveSwarmMoment = typeof LiveSwarmMoment.Type;

/** A swarm as a list and the chat card show it. */
export const LiveSwarm = Schema.Struct({
  id: LiveSwarmId,
  botId: BotId,
  projectId: ProjectId,
  goal: Schema.String,
  /** Pictures and files the owner gave with the goal. */
  attachments: Schema.optional(BotTaskAttachments),
  /** The master began it from a conversation, so the goal is in its words and not the owner's. */
  byBot: Schema.Boolean,
  /** The master's name for it; the goal's first line until it has chosen one. */
  title: Schema.String,
  summary: Schema.NullOr(Schema.String),
  status: LiveSwarmStatus,
  /** Everyone waits, nothing is left to hand out, and the master could not say how to go on. */
  stalled: Schema.Boolean,
  report: Schema.NullOr(Schema.String),
  /** How the master judged its own result once the swarm is `done`. */
  outcome: Schema.NullOr(Schema.Literals(["achieved", "partial", "blocked"])),
  maxWorking: NonNegativeInt,
  memberCount: NonNegativeInt,
  workingCount: NonNegativeInt,
  /** Members only the owner can move on: a permission, a question. */
  needsOwnerCount: NonNegativeInt,
  taskCount: NonNegativeInt,
  doneTaskCount: NonNegativeInt,
  postCount: NonNegativeInt,
  /** Its body is cut to an excerpt. */
  lastPost: Schema.NullOr(LiveSwarmPost),
  /** The newest question for the owner that is still open, in full. */
  question: Schema.NullOr(LiveSwarmPost),
  faces: Schema.Array(
    Schema.Struct({
      handle: LiveSwarmHandle,
      name: Schema.String,
      avatarSeed: Schema.String,
      avatarHue: BotAvatarHue,
      state: LiveSwarmMemberState,
    }),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  endedAt: Schema.NullOr(IsoDateTime),
});
export type LiveSwarm = typeof LiveSwarm.Type;

export const LiveSwarmListInput = Schema.Struct({});
export type LiveSwarmListInput = typeof LiveSwarmListInput.Type;

/** The first frame holds every swarm (`reset`); each later one only those that changed. */
export const LiveSwarmListFrame = Schema.Struct({
  reset: Schema.Boolean,
  swarms: ForwardCompatibleArray(LiveSwarm),
  removed: Schema.Array(LiveSwarmId),
});
export type LiveSwarmListFrame = typeof LiveSwarmListFrame.Type;

export const LiveSwarmWatchInput = Schema.Struct({ swarmId: LiveSwarmId });
export type LiveSwarmWatchInput = typeof LiveSwarmWatchInput.Type;

/**
 * The first frame is the whole swarm (`reset`), except that a long board's older posts follow in
 * frames of their own. Each later one holds only the rows that changed, keyed by handle, id or
 * number, so a busy swarm costs a slow connection almost nothing.
 */
export const LiveSwarmFrame = Schema.Struct({
  reset: Schema.Boolean,
  swarm: LiveSwarm,
  groups: ForwardCompatibleArray(LiveSwarmGroup),
  tasks: ForwardCompatibleArray(LiveSwarmTask),
  members: ForwardCompatibleArray(LiveSwarmMember),
  /** Members taken off the plan before they ever started; everyone else retires and stays. */
  gone: Schema.Array(LiveSwarmHandle),
  posts: ForwardCompatibleArray(LiveSwarmPost),
  moments: ForwardCompatibleArray(LiveSwarmMoment),
});
export type LiveSwarmFrame = typeof LiveSwarmFrame.Type;

/** How many members work at the same time; the rest wait for a turn. */
export const LIVE_SWARM_MAX_WORKING_DEFAULT = 6;
export const LIVE_SWARM_MAX_WORKING_LIMIT = 16;

export const LiveSwarmStartInput = Schema.Struct({
  botId: BotId,
  goal: TrimmedNonEmptyString.check(Schema.isMaxLength(LIVE_SWARM_GOAL_MAX_LENGTH)),
  /** Pictures and files for the master, uploaded but not yet used. */
  attachments: Schema.optional(BotTaskAttachments),
  /** The same key returns the swarm it already started. */
  clientRequestId: TrimmedNonEmptyString,
  /** Hold the team until the owner approved it. Missing follows the bot's plan approval setting. */
  approvePlan: Schema.optional(Schema.Boolean),
  maxWorking: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: LIVE_SWARM_MAX_WORKING_LIMIT })),
  ),
});
export type LiveSwarmStartInput = typeof LiveSwarmStartInput.Type;

export const LiveSwarmResult = Schema.Struct({ swarm: LiveSwarm });
export type LiveSwarmResult = typeof LiveSwarmResult.Type;

export const LiveSwarmPostInput = Schema.Struct({
  swarmId: LiveSwarmId,
  /** Handles or `all`; empty speaks to the master. */
  to: Schema.Array(Schema.String),
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(LIVE_SWARM_POST_MAX_LENGTH)),
  clientRequestId: TrimmedNonEmptyString,
});
export type LiveSwarmPostInput = typeof LiveSwarmPostInput.Type;

export const LiveSwarmPostResult = Schema.Struct({ seq: NonNegativeInt });
export type LiveSwarmPostResult = typeof LiveSwarmPostResult.Type;

export const LiveSwarmControlInput = Schema.Struct({
  swarmId: LiveSwarmId,
  /**
   * `approve` lets a planned team start. `stop` halts every member and keeps the swarm, `resume`
   * lets it go on, and `delete` takes a swarm that is not running off the list.
   */
  action: Schema.Literals(["approve", "stop", "resume", "delete"]),
});
export type LiveSwarmControlInput = typeof LiveSwarmControlInput.Type;

export const LiveSwarmMemberControlInput = Schema.Struct({
  swarmId: LiveSwarmId,
  handle: LiveSwarmHandle,
  /**
   * `interrupt` ends its current turn, `retry` lets a failed or paused member go on now, and
   * `retire` takes it out of the swarm.
   */
  action: Schema.Literals(["interrupt", "retry", "retire", "model"]),
  /** With `model`: what the member runs on from its next turn. */
  modelSelection: Schema.optional(ModelSelection),
});
export type LiveSwarmMemberControlInput = typeof LiveSwarmMemberControlInput.Type;

export class LiveSwarmError extends Schema.TaggedError<LiveSwarmError>()("LiveSwarmError", {
  message: Schema.String,
  swarmId: Schema.optional(LiveSwarmId),
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Marks a thread as a member's own. Only the server sets it. */
export const LiveSwarmThreadMember = Schema.Struct({
  swarmId: LiveSwarmId,
  handle: LiveSwarmHandle,
});
export type LiveSwarmThreadMember = typeof LiveSwarmThreadMember.Type;
