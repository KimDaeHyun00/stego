import type { EnvironmentId } from "@stego-dev/contracts";
import { resolveProviderInstanceDisplayName } from "@stego-dev/client-runtime/state/provider-instance-display";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, PuzzleIcon } from "lucide-react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import {
  MarketplaceCopyField,
  MarketplaceDetail,
  MarketplaceDetailSection,
} from "./MarketplaceDetail";
import {
  MarketplaceEmpty,
  MarketplaceNotice,
  MarketplaceRows,
  MarketplaceShelf,
} from "./MarketplacePrimitives";
import {
  MARKETPLACE_SKILL_SOURCE_LABELS,
  type MarketplaceSkill,
  type MarketplaceSkillEntry,
  type MarketplaceSkillGroup,
} from "./marketplaceData";
import type { MarketplaceSkillsReport } from "./useMarketplaceSkills";

const AGENTS_SHOWN = 3;

function AgentIcon({ entry }: { readonly entry: MarketplaceSkillEntry }) {
  return (
    <ProviderInstanceIcon
      driverKind={entry.provider.driver}
      displayName={entry.providerName}
      accentColor={entry.provider.accentColor}
      acpRegistryIconUrl={entry.provider.iconUrl}
      size="compact"
      iconClassName="size-3.5"
    />
  );
}

/** The agents that have a skill. Their names are one hover away. */
function SkillAgents({ agents }: { readonly agents: ReadonlyArray<MarketplaceSkillEntry> }) {
  const names = agents.map((entry) => entry.providerName).join(", ");
  const rest = agents.length - AGENTS_SHOWN;
  return (
    <SharedTooltipTrigger
      render={<span role="img" aria-label={names} className="flex items-center gap-1.5" />}
      label={names}
    >
      {agents.slice(0, AGENTS_SHOWN).map((entry) => (
        <AgentIcon key={entry.key} entry={entry} />
      ))}
      {rest > 0 ? (
        <span className="text-2xs text-muted-foreground tabular-nums">+{rest}</span>
      ) : null}
    </SharedTooltipTrigger>
  );
}

/** One skill on one line: its name, what it does, and who has it. The whole row opens it. */
function SkillRow({
  skill,
  onOpen,
}: {
  readonly skill: MarketplaceSkill;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  // "plugin:skill": every skill of a plugin starts alike, so what tells them apart stands out.
  const [, plugin, name] = /^([^\s:]+:)(\S.*)$/.exec(skill.name) ?? [];
  return (
    <li className="relative flex min-h-11 min-w-0 items-center gap-3 px-3 py-2 transition-colors duration-150 first:rounded-t-xl last:rounded-b-xl hover:bg-foreground/4 motion-reduce:transition-none">
      <button
        type="button"
        aria-label={gt`Show details for ${{ app: skill.name }}`}
        onClick={onOpen}
        className="absolute inset-0 cursor-pointer rounded-[inherit] outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
      <div className="pointer-events-none flex min-w-0 flex-1 flex-col @min-[48rem]/marketplace:flex-row @min-[48rem]/marketplace:items-baseline @min-[48rem]/marketplace:gap-4">
        <h3 className="truncate text-sm leading-5 font-medium text-foreground @min-[48rem]/marketplace:w-80 @min-[48rem]/marketplace:shrink-0">
          {plugin === undefined ? null : (
            <span className="font-normal text-muted-foreground">{plugin}</span>
          )}
          {name ?? skill.name}
        </h3>
        {skill.description === undefined ? null : (
          <p className="min-w-0 truncate text-xs leading-5 text-muted-foreground">
            {skill.description}
          </p>
        )}
      </div>
      <span className="relative flex shrink-0">
        <SkillAgents agents={skill.agents} />
      </span>
    </li>
  );
}

/** One skill, opened from the list. */
export function MarketplaceSkillDetail({
  skill,
  environmentId,
}: {
  readonly skill: MarketplaceSkill;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const m = useMessages();
  const [first] = skill.agents;
  return (
    <MarketplaceDetail
      title={skill.name}
      status={
        <p className="text-sm leading-5 text-muted-foreground">
          {m(MARKETPLACE_SKILL_SOURCE_LABELS[skill.sourceKind])}
        </p>
      }
      description={skill.longDescription}
    >
      {first === undefined ? null : (
        <MarketplaceDetailSection title={gt`Type this in a message to use it`}>
          <MarketplaceCopyField value={`$${first.skill.name}`} />
        </MarketplaceDetailSection>
      )}
      <MarketplaceDetailSection title={gt`Agents that have it`}>
        <ul className="flex flex-col divide-y divide-border/50 glass-panel rounded-xl">
          {skill.agents.map((entry) => (
            <li key={entry.key} className="first:rounded-t-xl last:rounded-b-xl">
              <Link
                to="/settings/providers"
                search={{ environmentId, instanceId: entry.provider.instanceId }}
                className="flex min-h-10 min-w-0 items-center gap-2.5 rounded-[inherit] px-3 text-sm text-foreground outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:min-h-11"
              >
                <AgentIcon entry={entry} />
                <span className="min-w-0 flex-1 truncate">{entry.providerName}</span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-4 shrink-0 text-icon-muted rtl:rotate-180"
                />
              </Link>
            </li>
          ))}
        </ul>
      </MarketplaceDetailSection>
    </MarketplaceDetail>
  );
}

/** Agents that did not answer, with a way to ask them again. */
function UnreadSkills({ report }: { readonly report: MarketplaceSkillsReport }) {
  const gt = useGT();
  const names = report.failed.map(resolveProviderInstanceDisplayName).join(", ");
  return (
    <MarketplaceNotice
      tone="warning"
      action={
        <Button
          size="xs"
          variant="outline"
          disabled={report.reading}
          onClick={() => void report.retry()}
        >
          <T>Try again</T>
        </Button>
      }
    >
      {gt`Couldn't read the skills of ${{ agents: names }}.`}
    </MarketplaceNotice>
  );
}

export function MarketplaceSkills({
  groups,
  report,
  onOpen,
}: {
  readonly groups: ReadonlyArray<MarketplaceSkillGroup>;
  readonly report: MarketplaceSkillsReport;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { project } = report;

  if (groups.length === 0 && report.failed.length === 0) {
    const waiting = report.providers === null || report.reading;
    return (
      <MarketplaceEmpty
        waiting={waiting}
        icon={<PuzzleIcon aria-hidden />}
        title={waiting ? <T>Checking skills</T> : <T>No skills reported</T>}
        description={
          waiting ? (
            <T>Asking each agent which skills it has.</T>
          ) : (
            <T>Skills you add to an agent, such as Codex or Claude, show up here by themselves.</T>
          )
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {report.failed.length === 0 ? null : <UnreadSkills report={report} />}
      {groups.map(({ sourceKind, skills }) => (
        <MarketplaceShelf
          key={sourceKind}
          id={`marketplace-skills-${sourceKind}`}
          title={m(MARKETPLACE_SKILL_SOURCE_LABELS[sourceKind])}
          count={skills.length}
          {...(project !== null && (sourceKind === "project" || sourceKind === "repo")
            ? { description: gt`Only while working in ${{ project }}.` }
            : {})}
        >
          <MarketplaceRows layoutKey={skills.map((skill) => skill.key).join()}>
            {skills.map((skill) => (
              <SkillRow key={skill.key} skill={skill} onOpen={() => onOpen(skill.key)} />
            ))}
          </MarketplaceRows>
        </MarketplaceShelf>
      ))}
    </div>
  );
}
