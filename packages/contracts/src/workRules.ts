import * as Schema from "effect/Schema";

import {
  ForwardCompatibleArray,
  IsoDateTime,
  MessageId,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { BotId, BotTaskId } from "./bot.ts";
import { LiveSwarmId } from "./liveSwarm.ts";
import { ModelSelection } from "./modelSelection.ts";

/** Where the user gave an instruction: a code session, or a conversation with a bot. */
export const WorkSurface = Schema.Literals(["code", "bot"]);
export type WorkSurface = typeof WorkSurface.Type;

/** The conversation an instruction came from. `title` is the session's or bot's current name. */
export const WorkSource = Schema.Struct({
  surface: WorkSurface,
  title: Schema.String,
  projectId: Schema.NullOr(ProjectId),
  threadId: Schema.NullOr(ThreadId),
  messageId: Schema.NullOr(MessageId),
  botId: Schema.optionalKey(BotId),
  botTaskId: Schema.optionalKey(BotTaskId),
  swarmId: Schema.optionalKey(LiveSwarmId),
});
export type WorkSource = typeof WorkSource.Type;

export const WorkRuleId = TrimmedNonEmptyString.pipe(Schema.brand("WorkRuleId"));
export type WorkRuleId = typeof WorkRuleId.Type;

export const WorkRuleSuggestionId = TrimmedNonEmptyString.pipe(
  Schema.brand("WorkRuleSuggestionId"),
);
export type WorkRuleSuggestionId = typeof WorkRuleSuggestionId.Type;

export const WORK_RULE_TEXT_MAX_LENGTH = 400;
const WORK_RULE_SKILLS_MAX = 5;

export const WorkRuleText = TrimmedNonEmptyString.check(
  Schema.isMaxLength(WORK_RULE_TEXT_MAX_LENGTH),
);
export const WorkRuleSkills = Schema.Array(TrimmedNonEmptyString).check(
  Schema.isMaxLength(WORK_RULE_SKILLS_MAX),
);

/** `projectId` null means every project of this user on this environment. */
export const WorkRuleScope = Schema.Struct({
  projectId: Schema.NullOr(ProjectId),
  code: Schema.Boolean,
  bots: Schema.Boolean,
});
export type WorkRuleScope = typeof WorkRuleScope.Type;

/**
 * What a rule does besides its words, each agreed to on its own. `delegation` and `swarm` let
 * agents spend more of the user's plan, so neither is ever inferred from the rule's words.
 */
export const WorkRuleGrants = Schema.Struct({
  skills: WorkRuleSkills,
  /** New sessions, and bots without a model of their own, start on this. */
  model: Schema.NullOr(ModelSelection),
  /** A reasoning level by the name its model gives it, such as `high`. */
  effort: Schema.NullOr(TrimmedNonEmptyString),
  delegation: Schema.Boolean,
  swarm: Schema.Boolean,
});
export type WorkRuleGrants = typeof WorkRuleGrants.Type;

export const NO_WORK_RULE_GRANTS: WorkRuleGrants = {
  skills: [],
  model: null,
  effort: null,
  delegation: false,
  swarm: false,
};

export const WorkRule = Schema.Struct({
  id: WorkRuleId,
  text: WorkRuleText,
  scope: WorkRuleScope,
  grants: WorkRuleGrants,
  enabled: Schema.Boolean,
  /** Null for a rule written in settings, or once its conversation was deleted. */
  source: Schema.NullOr(WorkSource),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type WorkRule = typeof WorkRule.Type;

/** What the instruction asks for, as read from its words. Nothing here is agreed to yet. */
export const WorkRuleAsks = Schema.Struct({
  skills: WorkRuleSkills,
  model: Schema.NullOr(ModelSelection),
  /** A model the instruction names that no account on this environment offers. */
  unknownModel: Schema.NullOr(TrimmedNonEmptyString),
  effort: Schema.NullOr(TrimmedNonEmptyString),
  delegation: Schema.Boolean,
  swarm: Schema.Boolean,
});
export type WorkRuleAsks = typeof WorkRuleAsks.Type;

/** A standing instruction found in what the user wrote, waiting for them to decide. */
export const WorkRuleSuggestion = Schema.Struct({
  id: WorkRuleSuggestionId,
  text: WorkRuleText,
  asks: WorkRuleAsks,
  /** Null once its conversation was deleted. */
  source: Schema.NullOr(WorkSource),
  createdAt: IsoDateTime,
});
export type WorkRuleSuggestion = typeof WorkRuleSuggestion.Type;

export const WorkRulesSubscribeInput = Schema.Struct({});

export const WorkRulesSnapshot = Schema.Struct({
  rules: ForwardCompatibleArray(WorkRule),
  suggestions: ForwardCompatibleArray(WorkRuleSuggestion),
  /** Instructions the user chose not to be asked about again, newest first. */
  declined: ForwardCompatibleArray(WorkRuleSuggestion),
});
export type WorkRulesSnapshot = typeof WorkRulesSnapshot.Type;

const WorkRuleFields = {
  text: WorkRuleText,
  scope: WorkRuleScope,
  grants: WorkRuleGrants,
};

/** `once` and `never` save no rule; `never` also stops asking about the same thing. */
export const WorkRuleDecision = Schema.Union([
  Schema.Struct({ type: Schema.Literal("once") }),
  Schema.Struct({ type: Schema.Literal("never") }),
  Schema.Struct({ type: Schema.Literal("remember"), ...WorkRuleFields }),
]);
export type WorkRuleDecision = typeof WorkRuleDecision.Type;

export const WorkRulesDecideInput = Schema.Struct({
  suggestionId: WorkRuleSuggestionId,
  decision: WorkRuleDecision,
});
export type WorkRulesDecideInput = typeof WorkRulesDecideInput.Type;

export const WorkRulesCreateInput = Schema.Struct(WorkRuleFields);
export type WorkRulesCreateInput = typeof WorkRulesCreateInput.Type;

export const WorkRulesUpdateInput = Schema.Struct({
  id: WorkRuleId,
  text: Schema.optionalKey(WorkRuleText),
  scope: Schema.optionalKey(WorkRuleScope),
  grants: Schema.optionalKey(WorkRuleGrants),
  enabled: Schema.optionalKey(Schema.Boolean),
});
export type WorkRulesUpdateInput = typeof WorkRulesUpdateInput.Type;

export const WorkRulesDeleteInput = Schema.Struct({ id: WorkRuleId });
export type WorkRulesDeleteInput = typeof WorkRulesDeleteInput.Type;

/** Takes back `never`, so the same instruction is asked about the next time it comes up. */
export const WorkRulesAskAgainInput = Schema.Struct({ suggestionId: WorkRuleSuggestionId });
export type WorkRulesAskAgainInput = typeof WorkRulesAskAgainInput.Type;

export const WorkRulesMutationResult = Schema.Struct({});

export class WorkRulesError extends Schema.TaggedError<WorkRulesError>()("WorkRulesError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
