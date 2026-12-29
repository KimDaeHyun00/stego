import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { OrchestrationV2PlanStep } from "./orchestrationV2.ts";
import { WorkSource, WorkSurface } from "./workRules.ts";

/** What an instruction came to. `stopped` is work the user or a restart ended early. */
export const WorkLogState = Schema.Literals([
  "queued",
  "working",
  "needs_you",
  "done",
  "failed",
  "stopped",
]);
export type WorkLogState = typeof WorkLogState.Type;

/** A few words on one entry, written by the text generation model from the conversation. */
export const WorkNote = Schema.Struct({
  title: Schema.String,
  /** What came of it in one sentence. Empty while nothing has. */
  summary: Schema.String,
  /** The user only asked or talked something over, so there is nothing to tick off. */
  question: Schema.Boolean,
  /** What the work consisted of. Not a plan: for work that kept no task list of its own. */
  steps: Schema.Array(Schema.Struct({ text: Schema.String, done: Schema.Boolean })),
});
export type WorkNote = typeof WorkNote.Type;

export const WorkLogItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  state: WorkLogState,
  /** Set when a bot's completion receipt shows checks that passed. */
  verified: Schema.Boolean,
  instruction: Schema.String,
  /** The agent's own task list. */
  steps: Schema.optionalKey(Schema.Array(OrchestrationV2PlanStep)),
  /** Absent until it is written, so show the instruction and the summary without it. */
  note: Schema.optionalKey(WorkNote),
  /** What came of it, in the agent's own closing words or the failure's. Null while unknown. */
  summary: Schema.NullOr(Schema.String),
  /** Short replies such as "go on" that carried this instruction further. */
  followUps: NonNegativeInt,
  source: WorkSource,
  requestedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
});
export type WorkLogItem = typeof WorkLogItem.Type;

export const WORK_LOG_PAGE_SIZE = 60;
const WORK_LOG_LIMIT_MAX = 600;

export const WorkLogSubscribeInput = Schema.Struct({
  /** Matching instructions read back from the newest. Short replies in between count too. */
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WORK_LOG_LIMIT_MAX })),
  surface: Schema.optionalKey(WorkSurface),
  projectId: Schema.optionalKey(ProjectId),
  search: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
});
export type WorkLogSubscribeInput = typeof WorkLogSubscribeInput.Type;

export const WorkLogSnapshot = Schema.Struct({
  items: ForwardCompatibleArray(WorkLogItem),
  hasMore: Schema.Boolean,
  /** Notes are being written, so some of these words are about to change. */
  tidying: Schema.optionalKey(Schema.Boolean),
});
export type WorkLogSnapshot = typeof WorkLogSnapshot.Type;

export const WorkLinkId = TrimmedNonEmptyString.pipe(Schema.brand("WorkLinkId"));
export type WorkLinkId = typeof WorkLinkId.Type;

export const WorkLinkKind = Schema.Literals([
  "repository",
  "skill",
  "docs",
  "pull_request",
  "issue",
  "package",
  "design",
  "video",
  "file",
  "page",
]);
export type WorkLinkKind = typeof WorkLinkKind.Type;

/** One time the user handed the link over, with the words around it. */
export const WorkLinkSource = Schema.Struct({
  ...WorkSource.fields,
  givenAt: IsoDateTime,
  excerpt: Schema.String,
  /** What the user wanted with it, in the text generation model's words. */
  purpose: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkLinkSource = typeof WorkLinkSource.Type;

export const WORK_LINK_NAME_MAX_LENGTH = 120;
export const WORK_LINK_ABOUT_MAX_LENGTH = 300;

export const WorkLink = Schema.Struct({
  id: WorkLinkId,
  url: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  /** What it is for, from the conversation or the user. Null when nothing there says so. */
  about: Schema.NullOr(Schema.String),
  kind: WorkLinkKind,
  /** Every time it was handed over, newest first. */
  sources: Schema.Array(WorkLinkSource),
});
export type WorkLink = typeof WorkLink.Type;

export const WORK_LINKS_PAGE_SIZE = 60;
const WORK_LINKS_LIMIT_MAX = 1_000;

export const WorkLinksListInput = Schema.Struct({
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: WORK_LINKS_LIMIT_MAX })),
  search: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  kind: Schema.optionalKey(WorkLinkKind),
  surface: Schema.optionalKey(WorkSurface),
  /** Lists the links the user hid instead of the others. */
  hidden: Schema.optionalKey(Schema.Boolean),
});
export type WorkLinksListInput = typeof WorkLinksListInput.Type;

export const WorkLinksListResult = Schema.Struct({
  links: ForwardCompatibleArray(WorkLink),
  /** Every link that matches, for "60 of 214". */
  total: NonNegativeInt,
  hiddenCount: NonNegativeInt,
  /** Notes are being written, so ask again shortly. */
  tidying: Schema.optionalKey(Schema.Boolean),
});
export type WorkLinksListResult = typeof WorkLinksListResult.Type;

/** The user's own words win over what was read from the conversation, also for later sources. */
export const WorkLinksUpdateInput = Schema.Struct({
  id: WorkLinkId,
  name: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(WORK_LINK_NAME_MAX_LENGTH)),
  ),
  about: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(WORK_LINK_ABOUT_MAX_LENGTH))),
  kind: Schema.optionalKey(WorkLinkKind),
  hidden: Schema.optionalKey(Schema.Boolean),
});
export type WorkLinksUpdateInput = typeof WorkLinksUpdateInput.Type;

export const WorkLinksUpdateResult = Schema.Struct({});

export class WorkRecordError extends Schema.TaggedError<WorkRecordError>()("WorkRecordError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
