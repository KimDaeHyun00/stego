import {
  isProviderAvailable,
  type ModelSelection,
  type ProjectId,
  type ServerProvider,
  type ServerProviderModel,
  type WorkRule,
  type WorkRuleScope,
  type WorkSurface,
} from "@stego-dev/contracts";

import { REASONING_EFFORT_OPTION_IDS } from "./model.ts";
import { isDesignRequest, workRuleOccasion } from "./workPreferences.ts";

/** The rules that may choose the model of this request: one about design leaves other work alone. */
export function rulesForRequest(
  rules: ReadonlyArray<WorkRule>,
  text: string,
): ReadonlyArray<WorkRule> {
  if (isDesignRequest(text)) return rules;
  const fitting = rules.filter((rule) => workRuleOccasion(rule.text) !== "design");
  return fitting.length === rules.length ? rules : fitting;
}

/**
 * The rules a message carries. The agent judges by their words when one holds, except for helpers
 * and swarms: what was agreed to for design starts none elsewhere.
 */
export function rulesToTell(rules: ReadonlyArray<WorkRule>, text: string): ReadonlyArray<WorkRule> {
  const fitting = new Set(rulesForRequest(rules, text));
  return rules.map((rule) =>
    fitting.has(rule)
      ? rule
      : { ...rule, grants: { ...rule.grants, delegation: false, swarm: false } },
  );
}

/** Every message carries its rules, so past this they cost more than they help. */
export const WORK_RULES_TEXT_BUDGET = 3_000;

function covers(scope: WorkRuleScope, surface: WorkSurface, projectId: ProjectId | null): boolean {
  return (
    (surface === "code" ? scope.code : scope.bots) &&
    (scope.projectId === null || scope.projectId === projectId)
  );
}

/** The rules that hold somewhere, closest fit last: a project's own after the general ones. */
export function activeWorkRules(
  rules: ReadonlyArray<WorkRule>,
  where: { readonly surface: WorkSurface; readonly projectId: ProjectId | null },
): ReadonlyArray<WorkRule> {
  return rules
    .filter((rule) => rule.enabled && covers(rule.scope, where.surface, where.projectId))
    .sort(
      (left, right) =>
        Number(left.scope.projectId !== null) - Number(right.scope.projectId !== null) ||
        left.updatedAt.localeCompare(right.updatedAt),
    );
}

/** The most rule text one message can carry once `rule` is on. */
export function workRulesTextLength(
  rules: ReadonlyArray<WorkRule>,
  rule: Pick<WorkRule, "text" | "scope">,
): number {
  const others = rules.filter(
    (other) =>
      other.enabled &&
      ((other.scope.code && rule.scope.code) || (other.scope.bots && rule.scope.bots)) &&
      (other.scope.projectId === null ||
        rule.scope.projectId === null ||
        other.scope.projectId === rule.scope.projectId),
  );
  return others.reduce((total, other) => total + other.text.length, rule.text.length);
}

export const isUsableProvider = (provider: ServerProvider) =>
  provider.enabled &&
  provider.installed &&
  provider.auth.status !== "unauthenticated" &&
  isProviderAvailable(provider);

/** The control that sets how much a model reasons, or undefined when it has none. */
export function reasoningEffortControl(model: ServerProviderModel | undefined) {
  const controls = (model?.capabilities?.optionDescriptors ?? []).flatMap((descriptor) =>
    descriptor.type === "select" ? [descriptor] : [],
  );
  return (
    controls.find((descriptor) => descriptor.role === "reasoning") ??
    REASONING_EFFORT_OPTION_IDS.map((id) =>
      controls.find((descriptor) => descriptor.id === id),
    ).find((descriptor) => descriptor !== undefined)
  );
}

/** The selection with this reasoning level, or null when its model has no such level. */
export function withReasoningEffort(
  selection: ModelSelection,
  models: ReadonlyArray<ServerProviderModel>,
  effort: string,
): ModelSelection | null {
  const control = reasoningEffortControl(
    models.find((candidate) => candidate.slug === selection.model),
  );
  const level = control?.options.find((option) => option.id.toLowerCase() === effort.toLowerCase());
  if (control === undefined || level === undefined) return null;
  const others = (selection.options ?? []).filter((option) => option.id !== control.id);
  return { ...selection, options: [...others, { id: control.id, value: level.id }] };
}

/** What new work starts on by the user's rules, with `base` where no rule names a model. */
export type WorkRuleModel =
  | { readonly type: "none" }
  | { readonly type: "ready"; readonly selection: ModelSelection }
  /** Nothing is swapped in for a model that is not there: the user hears about it and decides. */
  | { readonly type: "unavailable"; readonly rule: WorkRule; readonly wanted: string };

/** What a rule asks for, in the names any account here gives it. */
function nameWanted(
  providers: ReadonlyArray<ServerProvider>,
  slug: string,
  effort: string | null,
): string {
  const models = providers.flatMap((provider) => provider.models);
  const model = models.find((candidate) => candidate.slug === slug)?.name ?? slug;
  if (effort === null) return model;
  const level = models
    .flatMap((candidate) => reasoningEffortControl(candidate)?.options ?? [])
    .find((option) => option.id.toLowerCase() === effort.toLowerCase());
  return `${model} · ${level?.label ?? effort}`;
}

export function resolveWorkRuleModel(input: {
  readonly rules: ReadonlyArray<WorkRule>;
  readonly surface: WorkSurface;
  readonly projectId: ProjectId | null;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly base: ModelSelection | null;
}): WorkRuleModel {
  const active = activeWorkRules(input.rules, input);
  const modelRule = active.findLast((rule) => rule.grants.model !== null);
  const effortRule = active.findLast((rule) => rule.grants.effort !== null);
  if (modelRule === undefined && effortRule === undefined) return { type: "none" };
  const selection = modelRule?.grants.model ?? input.base;
  if (selection === null) return { type: "none" };
  const provider = input.providers.find((entry) => entry.instanceId === selection.instanceId);
  if (modelRule !== undefined) {
    const offered = provider?.models.some((model) => model.slug === selection.model) === true;
    if (provider === undefined || !isUsableProvider(provider) || !offered) {
      const wanted = nameWanted(input.providers, selection.model, null);
      return { type: "unavailable", rule: modelRule, wanted };
    }
  }
  const effort = effortRule?.grants.effort;
  if (effortRule === undefined || effort == null) return { type: "ready", selection };
  const leveled = withReasoningEffort(selection, provider?.models ?? [], effort);
  if (leveled !== null) return { type: "ready", selection: leveled };
  const wanted = nameWanted(input.providers, selection.model, effort);
  return { type: "unavailable", rule: effortRule, wanted };
}

/** Whether an agent finds this skill in the folder it works in, by any name it answers to. */
export function isSkillOffered(
  provider: ServerProvider | undefined,
  skill: string,
  cwd: string | null,
): boolean {
  const found = [
    ...(provider?.skills ?? []),
    ...(provider?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd)?.skills ?? []),
  ];
  const wanted = skill.toLowerCase();
  return found.some(({ enabled, name }) => {
    const offered = name.toLowerCase();
    // A plugin's skills carry its name in front: "tools:pdf" is the skill people call "pdf".
    return enabled && (offered === wanted || offered.endsWith(`:${wanted}`));
  });
}
