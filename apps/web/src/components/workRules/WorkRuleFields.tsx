import { useAtomValue } from "@effect/atom-react";
import {
  ProjectId,
  type EnvironmentId,
  type WorkRuleAsks,
  type WorkRuleGrants,
  type WorkRuleScope,
} from "@stego-dev/contracts";
import { workRuleOccasion } from "@stego-dev/shared/workPreferences";
import { T, useGT } from "gt-react";
import { BotIcon, SquareTerminalIcon } from "lucide-react";
import type { ReactNode } from "react";

import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { BotModelPicker } from "../bots/BotModelPicker";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SwitchRow, SwitchRows } from "../ui/switch-row";
import { Toggle } from "../ui/toggle";
import { useRuleProjects } from "./useWorkRules";
import {
  grantsOfPick,
  isSkillKnown,
  levelName,
  modelName,
  pickOf,
  reasoningLevels,
} from "./workRules.logic";

const EVERY_PROJECT = "every-project";
const NO_LEVEL = "no-level";

/** Where a rule holds: in one project or in all of them, for code sessions, bots or both. */
export function WorkRuleScopeFields({
  environmentId,
  scope,
  disabled,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly scope: WorkRuleScope;
  readonly disabled: boolean;
  readonly onChange: (scope: WorkRuleScope) => void;
}) {
  const gt = useGT();
  const { nameOf, projects } = useRuleProjects(environmentId);
  const setSurfaces = (change: Partial<Pick<WorkRuleScope, "code" | "bots">>) => {
    const next = { ...scope, ...change };
    // A rule holds somewhere, so the last one cannot be let go.
    if (next.code || next.bots) onChange(next);
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
      <div className="w-48 max-w-full">
        <Select
          value={scope.projectId ?? EVERY_PROJECT}
          disabled={disabled}
          onValueChange={(next) => {
            if (next === null) return;
            onChange({ ...scope, projectId: next === EVERY_PROJECT ? null : ProjectId.make(next) });
          }}
        >
          <SelectTrigger size="compact" aria-label={gt`Where the rule holds`}>
            <SelectValue>{nameOf(scope.projectId)}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            <SelectItem value={EVERY_PROJECT}>{nameOf(null)}</SelectItem>
            {projects.map(({ id }) => (
              <SelectItem key={id} value={id}>
                {nameOf(id)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div role="group" aria-label={gt`Who follows the rule`} className="flex flex-wrap gap-1.5">
        <Toggle
          variant="outline"
          size="chip"
          disabled={disabled}
          pressed={scope.code}
          onPressedChange={(code) => setSurfaces({ code })}
        >
          <SquareTerminalIcon aria-hidden />
          <T>Code sessions</T>
        </Toggle>
        <Toggle
          variant="outline"
          size="chip"
          disabled={disabled}
          pressed={scope.bots}
          onPressedChange={(bots) => setSurfaces({ bots })}
        >
          <BotIcon aria-hidden />
          <T context="sidebar mode">Bots</T>
        </Toggle>
      </div>
    </div>
  );
}

/** A line among the switches that takes a choice instead. */
function ChoiceRow({
  title,
  detail,
  children,
}: {
  readonly title: ReactNode;
  readonly detail: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5 text-sm">
      <span className="min-w-0 flex-1 basis-48">
        <span className="block font-medium wrap-anywhere">{title}</span>
        <span className="mt-0.5 block text-xs leading-4 text-pretty wrap-anywhere text-muted-foreground">
          {detail}
        </span>
      </span>
      {children}
    </div>
  );
}

/**
 * What a rule may do besides its words. Each is agreed to on its own: a skill, the model with its
 * reasoning level, helpers and swarms. `every` offers all of them, otherwise only what is asked for.
 */
export function WorkRuleGrantFields({
  environmentId,
  text,
  scope,
  grants,
  asks,
  every = false,
  popupSide,
  disabled,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  /** The rule's words, which say what work it is about. */
  readonly text: string;
  readonly scope: WorkRuleScope;
  readonly grants: WorkRuleGrants;
  /** What the rule's words ask for. */
  readonly asks: WorkRuleAsks;
  readonly every?: boolean;
  readonly popupSide: "top" | "bottom";
  readonly disabled: boolean;
  readonly onChange: (grants: WorkRuleGrants) => void;
}) {
  const gt = useGT();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const set = (change: Partial<WorkRuleGrants>) => onChange({ ...grants, ...change });
  const skills = [...new Set([...asks.skills, ...grants.skills])];
  const model = grants.model ?? asks.model;
  const effort = grants.effort ?? asks.effort;
  const startsOn =
    workRuleOccasion(text) === "design" ? (
      <T>Design work in new sessions and by bots without a model of their own starts on it.</T>
    ) : (
      <T>New sessions and bots without a model of their own start on it.</T>
    );
  const picker = (
    <BotModelPicker
      framed
      popupSide={popupSide}
      environmentId={environmentId}
      projectId={scope.projectId}
      value={pickOf(grants, providers)}
      disabled={disabled}
      onChange={(picked) =>
        set(picked === null ? { model: null } : grantsOfPick(picked, providers))
      }
    />
  );
  const namesModel = model !== null || effort !== null || asks.unknownModel !== null;
  const wantsHelpers = every || asks.delegation || grants.delegation;
  const wantsSwarm = every || asks.swarm || grants.swarm;
  if (!every && skills.length === 0 && !namesModel && !wantsHelpers && !wantsSwarm) return null;
  return (
    <SwitchRows>
      {skills.map((skill) => (
        <SwitchRow
          key={skill}
          title={gt`Use the skill ${{ skill }}`}
          detail={
            isSkillKnown(providers, skill)
              ? undefined
              : gt`No agent here has it right now. An agent that cannot find it says so and uses no other.`
          }
          checked={grants.skills.includes(skill)}
          disabled={disabled}
          onCheckedChange={(on) =>
            set({
              skills: on
                ? [...grants.skills, skill]
                : grants.skills.filter((other) => other !== skill),
            })
          }
        />
      ))}
      {asks.unknownModel !== null ? (
        <ChoiceRow
          title={gt`${{ model: asks.unknownModel }} is not available here`}
          detail={<T>Nothing takes its place by itself. Pick one, or keep the rule without it.</T>}
        >
          {picker}
        </ChoiceRow>
      ) : every ? (
        <ChoiceRow title={<T>Model</T>} detail={startsOn}>
          {picker}
        </ChoiceRow>
      ) : model !== null || effort !== null ? (
        <SwitchRow
          title={
            model === null
              ? gt`Start with ${{ level: levelName(providers, effort ?? "") }} reasoning`
              : effort === null
                ? gt`Start on ${{ model: modelName(providers, model) }}`
                : gt`Start on ${{ model: modelName(providers, model) }} with ${{ level: levelName(providers, effort) }} reasoning`
          }
          detail={startsOn}
          checked={grants.model !== null || grants.effort !== null}
          disabled={disabled}
          onCheckedChange={(on) =>
            set(on ? { model: asks.model, effort: asks.effort } : { model: null, effort: null })
          }
        />
      ) : null}
      {every && grants.model === null ? (
        <ChoiceRow
          title={<T>Reasoning level</T>}
          detail={<T>For whatever model the work starts on.</T>}
        >
          <Select
            value={grants.effort ?? NO_LEVEL}
            disabled={disabled}
            onValueChange={(next) => set({ effort: next === NO_LEVEL ? null : next })}
          >
            <SelectTrigger size="sm" className="w-auto" aria-label={gt`Reasoning level`}>
              <SelectValue>
                {grants.effort === null ? gt`Not set` : levelName(providers, grants.effort)}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              <SelectItem value={NO_LEVEL}>
                <T>Not set</T>
              </SelectItem>
              {reasoningLevels(providers).map(({ id, label }) => (
                <SelectItem key={id} value={id}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </ChoiceRow>
      ) : null}
      {wantsHelpers ? (
        <SwitchRow
          title={<T>Start helper agents without asking</T>}
          detail={<T>Uses more of your plan. It stays off until you turn it on.</T>}
          checked={grants.delegation}
          disabled={disabled}
          onCheckedChange={(delegation) => set({ delegation })}
        />
      ) : null}
      {wantsSwarm ? (
        <SwitchRow
          title={<T>Start a swarm without asking</T>}
          detail={
            <T>
              Several agents work at once, which uses much more of your plan. Only a captain bot can
              start one.
            </T>
          }
          checked={grants.swarm}
          disabled={disabled}
          onCheckedChange={(swarm) => set({ swarm })}
        />
      ) : null}
    </SwitchRows>
  );
}
