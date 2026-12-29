import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_INTENT_CHECK_MODE,
  type EnvironmentId,
  type ProjectId,
  type WorkRule,
  type WorkRuleSuggestion,
  type WorkRulesUpdateInput,
  type WorkSource,
} from "@stego-dev/contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  EllipsisIcon,
  MessageSquareIcon,
  PencilIcon,
  PlusIcon,
  SquareTerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { useRowMenu } from "~/hooks/useRowMenu";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestConfirmDialog } from "../../confirmDialog";
import { formatDayHeading } from "../../timestampFormat";
import { reportBotActionFailure } from "../bots/BotDetailHeader";
import { INTENT_CHECK_MODES, intentCheckMode } from "../intentCheck/intentCheckModes";
import { Button, InlineButton } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { useOpenWorkSource } from "../workRecord/useOpenWorkSource";
import { WorkRecordFailure } from "../workRecord/WorkRecordParts";
import { wordsToFind } from "../workRecord/workRecord.logic";
import { useRuleProjects, useWorkRules } from "../workRules/useWorkRules";
import { WorkRuleCard } from "../workRules/WorkRuleCard";
import { WorkRuleDialog } from "../workRules/WorkRuleDialog";
import { levelName, missingFrom, modelName } from "../workRules/workRules.logic";
import { ScopedSwitch } from "./ScopedSwitch";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

/** The user's rules for how agents work, and how much agents ask before they start. */
export function WorkRulesSettings() {
  const setting = useSearchableSetting();
  const { environment, scope } = useSettingsScope();
  const connected = environment?.connection.phase === "connected";
  const config = environment?.serverConfig ?? null;
  if (!connected || config === null) {
    return (
      <SettingsPageContainer>
        <SettingsSection {...setting("work-rules")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect a machine to manage the rules its agents follow.</T>
          </p>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  if (config.environment.capabilities.workRecord !== true) {
    return (
      <SettingsPageContainer>
        <SettingsSection {...setting("work-rules")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>
              Update Stego on <Var>{environment.label}</Var> to keep rules for its agents.
            </T>
          </p>
        </SettingsSection>
      </SettingsPageContainer>
    );
  }
  const inProject = scope.kind === "project" || scope.kind === "checkout";
  return (
    <SettingsPageContainer>
      <BeforeWorkStarts />
      <Rules
        key={environment.environmentId}
        environmentId={environment.environmentId}
        projectIds={inProject ? scope.members.map(({ id }) => id) : null}
      />
    </SettingsPageContainer>
  );
}

function BeforeWorkStarts() {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const mode = useScopedSettings((settings) => settings.intentCheckMode);
  const suggestions = useScopedSettings((settings) => settings.workRuleSuggestionsEnabled);
  const updateSettings = useUpdateScopedSettings();
  const row = setting("intent-check");
  return (
    <SettingsSection title={gt`Before work starts`}>
      <SettingsRow
        {...row}
        serverScoped
        settingKeys={["intentCheckMode"]}
        description={gt`${{ detail: m(intentCheckMode(mode).detail) }} The + menu beside a message changes it for that conversation only.`}
        resetAction={
          mode === DEFAULT_INTENT_CHECK_MODE ? null : (
            <SettingResetButton
              ariaLabel={gt`Reset ${{ title: row.title }} to default`}
              onClick={() => updateSettings({ intentCheckMode: DEFAULT_INTENT_CHECK_MODE })}
            />
          )
        }
        control={
          <Select
            value={mode}
            onValueChange={(next) => {
              const picked = INTENT_CHECK_MODES.find((candidate) => candidate.mode === next);
              if (picked !== undefined) updateSettings({ intentCheckMode: picked.mode });
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-40" aria-label={row.title}>
              <SelectValue>{m(intentCheckMode(mode).label)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {INTENT_CHECK_MODES.map((candidate) => (
                <SelectItem hideIndicator key={candidate.mode} value={candidate.mode}>
                  {m(candidate.label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        {...setting("work-rule-suggestions")}
        serverScoped
        mobileInlineControl
        settingKeys={["workRuleSuggestionsEnabled"]}
        description={gt`When you tell an agent how to work from now on, a card in the chat asks whether to keep it. Nothing is kept without your answer.`}
        control={
          <ScopedSwitch
            settingKeys={["workRuleSuggestionsEnabled"]}
            checked={suggestions}
            aria-label={setting("work-rule-suggestions").title}
            onCheckedChange={(workRuleSuggestionsEnabled) =>
              updateSettings({ workRuleSuggestionsEnabled })
            }
          />
        }
      />
    </SettingsSection>
  );
}

/** Where a rule was said, which opens that conversation, and when. */
function SaidIn({
  source,
  day,
  onOpen,
}: {
  readonly source: WorkSource | null;
  readonly day: string;
  readonly onOpen: (source: WorkSource) => void;
}) {
  if (source === null) {
    return (
      <span>
        <T>Not linked to a conversation</T> · {day}
      </span>
    );
  }
  const Icon = source.surface === "bot" ? BotIcon : SquareTerminalIcon;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <InlineButton tone="muted" className="max-w-full min-w-0" onClick={() => onOpen(source)}>
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{source.title}</span>
      </InlineButton>
      <span aria-hidden>·</span>
      <span className="shrink-0">{day}</span>
    </span>
  );
}

/** Where a rule holds and what it may do, in one line. */
function useRuleSummary(environmentId: EnvironmentId): (rule: WorkRule) => string {
  const gt = useGT();
  const { nameOf } = useRuleProjects(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  return ({ grants, scope }) =>
    [
      nameOf(scope.projectId),
      scope.code && scope.bots
        ? gt`Code sessions and bots`
        : scope.code
          ? gt`Code sessions`
          : gt({ context: "sidebar mode" })`Bots`,
      ...grants.skills.map((skill) => gt`Skill ${{ skill }}`),
      ...(grants.model === null ? [] : [modelName(providers, grants.model)]),
      ...(grants.effort === null
        ? []
        : [gt`${{ level: levelName(providers, grants.effort) }} reasoning`]),
      ...(grants.delegation ? [gt`Helper agents`] : []),
      ...(grants.swarm ? [gt`Swarms`] : []),
    ].join(" · ");
}

function RuleRow({
  rule,
  summary,
  problem,
  day,
  canEdit,
  onOpenSource,
  onEdit,
  onSwitch,
  onDelete,
}: {
  readonly rule: WorkRule;
  readonly summary: string;
  /** What it names that this machine does not have. */
  readonly problem: ReactNode;
  readonly day: string;
  readonly canEdit: boolean;
  readonly onOpenSource: (source: WorkSource) => void;
  readonly onEdit: (rule: WorkRule) => void;
  readonly onSwitch: (rule: WorkRule, enabled: boolean) => Promise<boolean>;
  readonly onDelete: (rule: WorkRule) => void;
}) {
  const gt = useGT();
  const rowMenu = useRowMenu();
  // The switch shows what was picked until the machine has said so itself.
  const [picked, setPicked] = useState<boolean | null>(null);
  if (picked === rule.enabled) setPicked(null);
  const { source } = rule;
  return (
    <SettingsRow
      mobileInlineControl
      onContextMenu={rowMenu.onContextMenu}
      title={<span className="line-clamp-3 wrap-anywhere">{rule.text}</span>}
      description={summary}
      status={
        <span className="flex min-w-0 flex-col gap-1">
          <SaidIn source={source} day={day} onOpen={onOpenSource} />
          {problem}
        </span>
      }
      control={
        <>
          <Switch
            checked={picked ?? rule.enabled}
            disabled={!canEdit || picked !== null}
            aria-label={gt`Follow this rule: ${{ rule: rule.text }}`}
            onCheckedChange={(enabled) => {
              setPicked(enabled);
              void onSwitch(rule, enabled).then((saved) => {
                if (!saved) setPicked(null);
              });
            }}
          />
          {canEdit || source !== null ? (
            <Menu {...rowMenu.menu}>
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={gt`More actions for this rule: ${{ rule: rule.text }}`}
                  />
                }
              >
                <EllipsisIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup {...rowMenu.popup}>
                {canEdit ? (
                  <MenuItem onClick={() => onEdit(rule)}>
                    <PencilIcon aria-hidden />
                    <T>Edit</T>
                  </MenuItem>
                ) : null}
                {source === null ? null : (
                  <MenuItem onClick={() => onOpenSource(source)}>
                    <MessageSquareIcon aria-hidden />
                    <T>Open conversation</T>
                  </MenuItem>
                )}
                {canEdit ? (
                  <>
                    <MenuSeparator />
                    <MenuItem variant="destructive" onClick={() => onDelete(rule)}>
                      <Trash2Icon aria-hidden />
                      <T context="verb, remove for good">Delete</T>
                    </MenuItem>
                  </>
                ) : null}
              </MenuPopup>
            </Menu>
          ) : null}
        </>
      }
    />
  );
}

/** What a rule names that no account on this machine has. Work never swaps in something else. */
function MissingFrom({
  rule,
  environmentId,
}: {
  readonly rule: WorkRule;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  if (!rule.enabled) return null;
  const { model, skills } = missingFrom(rule, providers);
  if (model === null && skills.length === 0) return null;
  return (
    <span className="flex flex-col gap-1 text-warning-foreground">
      {model === null ? null : (
        <span>
          {gt`${{ model }} is not available here, so new work stops and tells you. Edit the rule or turn it off.`}
        </span>
      )}
      {skills.map((skill) => (
        <span key={skill}>{gt`No agent here has the skill ${{ skill }} right now.`}</span>
      ))}
    </span>
  );
}

function Rules({
  environmentId,
  projectIds,
}: {
  readonly environmentId: EnvironmentId;
  /** Null when the page shows every project. */
  readonly projectIds: ReadonlyArray<ProjectId> | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const setting = useSearchableSetting();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const { data, error, refresh } = useWorkRules(environmentId);
  const summaryOf = useRuleSummary(environmentId);
  const openSource = useOpenWorkSource(environmentId);
  const canEdit = useAtomValue(serverEnvironment.createWorkRule.permissionAtom(environmentId));
  const update = useAtomCommand(serverEnvironment.updateWorkRule, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteWorkRule, { reportFailure: false });
  const askAgain = useAtomCommand(serverEnvironment.askAboutWorkRuleAgain, {
    reportFailure: false,
  });
  // Null while closed. `rule` is null for a new one.
  const [dialog, setDialog] = useState<{ readonly rule: WorkRule | null } | null>(null);

  const dayOf = (iso: string) => formatDayHeading(iso, nowMs, m);
  const holdsHere = (projectId: ProjectId | null) =>
    projectIds === null || projectId === null || projectIds.includes(projectId);
  const saidHere = ({ source }: WorkRuleSuggestion) => holdsHere(source?.projectId ?? null);
  const rules = (data?.rules ?? []).filter(({ scope }) => holdsHere(scope.projectId));
  const waiting = (data?.suggestions ?? []).filter(saidHere);
  const declined = (data?.declined ?? []).filter(saidHere);

  const change = async (input: WorkRulesUpdateInput): Promise<boolean> => {
    const result = await update({ environmentId, input });
    reportBotActionFailure(result, gt`Could not change the rule.`);
    return result._tag === "Success";
  };
  const deleteRule = async ({ id, text }: WorkRule) => {
    const confirmed = await requestConfirmDialog(gt`Delete this rule?\n${{ rule: text }}`, {
      variant: "destructive",
      confirmLabel: gt({ context: "verb, remove for good" })`Delete`,
    });
    if (confirmed !== true) return;
    const result = await remove({ environmentId, input: { id } });
    reportBotActionFailure(result, gt`Could not delete the rule.`);
  };
  const ask = async ({ id }: WorkRuleSuggestion) => {
    const result = await askAgain({ environmentId, input: { suggestionId: id } });
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not save your decision.`);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`You will be asked the next time you say it`,
    });
  };

  return (
    <>
      {waiting.length === 0 ? null : (
        <SettingsSection variant="plain" title={gt`Waiting for your answer`}>
          <div className="flex flex-col gap-2.5">
            {waiting.map((suggestion) => (
              <div key={suggestion.id} className="flex min-w-0 flex-col gap-1.5">
                <WorkRuleCard environmentId={environmentId} suggestion={suggestion} />
                <div className="px-3.5 text-xs text-muted-foreground">
                  <SaidIn
                    source={suggestion.source}
                    day={dayOf(suggestion.createdAt)}
                    onOpen={(source) => void openSource(source, wordsToFind(suggestion.text))}
                  />
                </div>
              </div>
            ))}
          </div>
        </SettingsSection>
      )}
      <SettingsSection
        {...setting("work-rules")}
        description={gt`Agents follow these in new and running work. What you ask for in a message comes first.`}
        headerAction={
          canEdit ? (
            <Button size="xs" variant="outline" onClick={() => setDialog({ rule: null })}>
              <PlusIcon className="size-3" aria-hidden />
              <T>New rule</T>
            </Button>
          ) : null
        }
      >
        {error === null ? null : (
          <div className="p-3">
            <WorkRecordFailure message={error} onRetry={refresh} />
          </div>
        )}
        {data === null ? (
          error === null ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              <T>Reading your rules…</T>
            </p>
          ) : null
        ) : rules.length === 0 ? (
          <SettingsRow
            title={gt`No rules yet`}
            description={gt`Tell an agent how to work from now on, or write a rule here.`}
          />
        ) : (
          rules.map((rule) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              summary={summaryOf(rule)}
              problem={<MissingFrom rule={rule} environmentId={environmentId} />}
              day={dayOf(rule.createdAt)}
              canEdit={canEdit}
              onOpenSource={(source) => void openSource(source, wordsToFind(rule.text))}
              onEdit={(edited) => setDialog({ rule: edited })}
              onSwitch={({ id }, enabled) => change({ id, enabled })}
              onDelete={(deleted) => void deleteRule(deleted)}
            />
          ))
        )}
      </SettingsSection>
      {declined.length === 0 ? null : (
        <SettingsSection title={gt`Not asked about again`}>
          {declined.map((suggestion) => (
            <SettingsRow
              key={suggestion.id}
              mobileInlineControl
              title={<span className="line-clamp-3 wrap-anywhere">{suggestion.text}</span>}
              status={
                <SaidIn
                  source={suggestion.source}
                  day={dayOf(suggestion.createdAt)}
                  onOpen={(source) => void openSource(source, wordsToFind(suggestion.text))}
                />
              }
              control={
                canEdit ? (
                  <Button size="xs" variant="outline" onClick={() => void ask(suggestion)}>
                    <T>Ask again</T>
                  </Button>
                ) : null
              }
            />
          ))}
        </SettingsSection>
      )}
      {dialog === null ? null : (
        <WorkRuleDialog
          key={dialog.rule?.id ?? "new"}
          environmentId={environmentId}
          rule={dialog.rule}
          projectId={projectIds?.at(0) ?? null}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
