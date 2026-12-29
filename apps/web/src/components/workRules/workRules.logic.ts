import {
  NO_WORK_RULE_GRANTS,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
  type WorkRule,
  type WorkRuleAsks,
  type WorkRuleGrants,
  type WorkRuleScope,
  type WorkRuleSuggestion,
  type WorkSurface,
} from "@stego-dev/contracts";
import {
  readWorkRuleAsks,
  workRuleOccasion,
  type WorkPreferenceCatalog,
} from "@stego-dev/shared/workPreferences";
import {
  isSkillOffered,
  reasoningEffortControl,
  resolveWorkRuleModel,
  withReasoningEffort,
} from "@stego-dev/shared/workRules";

const RULE_SKILLS_MAX = 5;

/** A rule while somebody decides on it or changes it. */
export interface WorkRuleDraft {
  readonly text: string;
  readonly scope: WorkRuleScope;
  readonly grants: WorkRuleGrants;
}

const EVERYWHERE =
  /(?:모든|매|전체)\s?(?:프로젝트|세션|작업|대화|봇)|어디서나|\beverywhere\b|\b(?:all|every) (?:(?:of )?my |future )?(?:projects?|sessions?|tasks?|conversations?|bots?|work)\b/i;
const CODE_SESSIONS = /세션|\bsessions?\b/i;
const BOTS = /봇|\bbots?\b/i;

/** Where a rule holds unless its user widens it: where it was said, or as far as its words go. */
export function scopeSaid({
  text,
  source,
}: Pick<WorkRuleSuggestion, "text" | "source">): WorkRuleScope {
  const everywhere = EVERYWHERE.test(text);
  const toBot = source?.surface === "bot";
  return {
    projectId: everywhere ? null : (source?.projectId ?? null),
    code: everywhere || !toBot || CODE_SESSIONS.test(text),
    bots: everywhere || toBot || BOTS.test(text),
  };
}

/**
 * What an instruction asks for, as far as Stego may offer it unasked. A model for planning alone
 * would start all other work too, so that one stays off until its user turns it on.
 */
function offered(text: string, asks: WorkRuleAsks): WorkRuleAsks {
  return workRuleOccasion(text) === "other" ? { ...asks, model: null, effort: null } : asks;
}

/** Helpers and swarms spend more of the user's plan, so those stay off until they turn them on. */
export function draftOfSuggestion(suggestion: WorkRuleSuggestion): WorkRuleDraft {
  const { text } = suggestion;
  const asks = offered(text, suggestion.asks);
  return {
    text,
    scope: scopeSaid(suggestion),
    grants: {
      ...NO_WORK_RULE_GRANTS,
      skills: asks.skills,
      model: asks.model,
      effort: asks.effort,
    },
  };
}

const isSameModel = (left: ModelSelection | null, right: ModelSelection | null) =>
  left?.instanceId === right?.instanceId && left?.model === right?.model;

/**
 * The draft with other words. A skill or model they start to name is allowed along with them, and
 * one they no longer name is not. What was turned off stays off, and helpers are never turned on.
 */
export function withWords(
  { grants, scope, text: previous }: WorkRuleDraft,
  text: string,
  catalog: WorkPreferenceCatalog,
): WorkRuleDraft {
  const before = offered(previous, readWorkRuleAsks(previous, catalog));
  const after = offered(text, readWorkRuleAsks(text, catalog));
  const kept = grants.skills.filter(
    (skill) => after.skills.includes(skill) || !before.skills.includes(skill),
  );
  const named = after.skills.filter(
    (skill) => !before.skills.includes(skill) && !kept.includes(skill),
  );
  const unnamedModel = isSameModel(grants.model, before.model) ? null : grants.model;
  const unnamedEffort = grants.effort === before.effort ? null : grants.effort;
  return {
    text,
    scope,
    grants: {
      ...grants,
      skills: [...kept, ...named].slice(0, RULE_SKILLS_MAX),
      model: isSameModel(before.model, after.model) ? grants.model : (after.model ?? unnamedModel),
      effort: before.effort === after.effort ? grants.effort : (after.effort ?? unnamedEffort),
    },
  };
}

// Providers list their levels in an order of their own.
const LEVEL_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Every reasoning level an account here offers, by the names their models give them. */
export function reasoningLevels(
  providers: ReadonlyArray<ServerProvider>,
): ReadonlyArray<{ readonly id: string; readonly label: string }> {
  const levels = new Map<string, string>();
  for (const { enabled, models } of providers) {
    if (!enabled) continue;
    for (const model of models) {
      for (const { id, label } of reasoningEffortControl(model)?.options ?? []) {
        if (LEVEL_ORDER.includes(id) && !levels.has(id)) levels.set(id, label);
      }
    }
  }
  return LEVEL_ORDER.flatMap((id) => {
    const label = levels.get(id);
    return label === undefined ? [] : [{ id, label }];
  });
}

export function levelName(providers: ReadonlyArray<ServerProvider>, effort: string): string {
  return reasoningLevels(providers).find(({ id }) => id === effort)?.label ?? effort;
}

const modelsOf = (
  providers: ReadonlyArray<ServerProvider>,
  { instanceId }: Pick<ModelSelection, "instanceId">,
) => providers.find((provider) => provider.instanceId === instanceId)?.models ?? [];

export function modelName(
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
): string {
  const model = modelsOf(providers, selection).find(({ slug }) => slug === selection.model);
  return model?.name ?? selection.model;
}

/** A rule's model and reasoning level as one choice, which is how a picker shows them. */
export function pickOf(
  { effort, model }: WorkRuleGrants,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  if (model === null || effort === null) return model;
  return withReasoningEffort(model, modelsOf(providers, model), effort) ?? model;
}

/** What a picker answered, taken apart again. */
export function grantsOfPick(
  picked: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): Pick<WorkRuleGrants, "model" | "effort"> {
  const control = reasoningEffortControl(
    modelsOf(providers, picked).find(({ slug }) => slug === picked.model),
  );
  const { options = [], ...model } = picked;
  const others = options.filter(({ id }) => id !== control?.id);
  const level = options.find(({ id }) => id === control?.id)?.value;
  return {
    model: others.length === 0 ? model : { ...model, options: others },
    effort: typeof level === "string" ? level : null,
  };
}

/** The model a rule starts new work on, or null when no rule names one that is here. */
export function ruledModel(
  rules: ReadonlyArray<WorkRule>,
  place: { readonly surface: WorkSurface; readonly projectId: ProjectId | null },
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  const model = resolveWorkRuleModel({ ...place, rules, providers, base: null });
  return model.type === "ready" ? model.selection : null;
}

/** What a rule names and no account on this machine has. Nothing is ever put in its place. */
export function missingFrom(
  rule: WorkRule,
  providers: ReadonlyArray<ServerProvider>,
): { readonly model: string | null; readonly skills: ReadonlyArray<string> } {
  const model = resolveWorkRuleModel({
    rules: [{ ...rule, enabled: true }],
    surface: rule.scope.code ? "code" : "bot",
    projectId: rule.scope.projectId,
    providers,
    base: null,
  });
  return {
    model: model.type === "unavailable" ? model.wanted : null,
    skills: rule.grants.skills.filter((skill) => !isSkillKnown(providers, skill)),
  };
}

/** Whether any agent here has the skill, for itself or in one of the folders it has worked in. */
export function isSkillKnown(providers: ReadonlyArray<ServerProvider>, skill: string): boolean {
  return providers.some((provider) =>
    [null, ...(provider.workspaceSnapshots ?? []).map(({ cwd }) => cwd)].some((cwd) =>
      isSkillOffered(provider, skill, cwd),
    ),
  );
}
