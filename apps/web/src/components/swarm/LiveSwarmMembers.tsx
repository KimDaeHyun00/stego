import type { EnvironmentId, LiveSwarmGroup } from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { formatTokens } from "@stego-dev/shared/usageFormat";
import { T, useGT, useMessages } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { WorkElapsed } from "../bots/BotLiveTurn";
import { botToneStyle } from "../bots/BotMessage";
import { ChangeCounts } from "../bots/BotWorkChanges";
import { Badge } from "../ui/badge";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { memberSections, swarmEffort, type ShownMember } from "./liveSwarm.logic";
import { MemberFace, MemberStanding } from "./LiveSwarmPeople";
import { MemberModel } from "./MemberModel";
import type { LiveSwarmWords } from "./useLiveSwarmWords";

/** A small team is read at a glance; only a large one needs a search. */
const SEARCH_FROM = 9;

/** The same columns for every row, so that numbers can be compared down the list. */
const numbersClassName =
  "hidden w-16 shrink-0 text-end text-xs text-muted-foreground tabular-nums @2xl/swarm:block";

function MemberRow({
  member,
  group,
  environmentId,
  words,
  picked,
  counted,
  onOpen,
}: {
  readonly member: ShownMember;
  readonly group: LiveSwarmGroup | undefined;
  readonly environmentId: EnvironmentId;
  readonly words: LiveSwarmWords;
  readonly picked: boolean;
  /** Some engine in the swarm says how many tokens it used. */
  readonly counted: boolean;
  readonly onOpen: (handle: string) => void;
}) {
  const messages = useMessages();
  const locale = useFormattingLocale();
  const tokens = member.inputTokens + member.outputTokens;
  const additions = member.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = member.files.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <li className="min-w-0 list-none">
      <button
        type="button"
        data-swarm-member={member.handle}
        aria-pressed={picked}
        onClick={() => onOpen(member.handle)}
        style={botToneStyle(member.avatarHue)}
        className="bot-tone flex min-h-13 w-full min-w-0 cursor-pointer items-center gap-3 px-3.5 py-2 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:bg-foreground/5 motion-reduce:transition-none"
      >
        <MemberFace member={member} className="size-8" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="max-w-2/3 shrink-0 truncate text-sm leading-5 font-medium text-foreground">
              {member.name}
            </span>
            {group === undefined ? null : (
              <Badge
                size="sm"
                variant="secondary"
                className="max-w-28 min-w-0 shrink @max-md/swarm:hidden"
              >
                <span className="truncate">{group.name}</span>
              </Badge>
            )}
            <span className="min-w-0 truncate text-xs text-muted-foreground">{member.role}</span>
          </span>
          <MemberStanding member={member} words={words} listed>
            {member.state === "working" ? (
              <WorkElapsed startedAt={member.stateSince} environmentId={environmentId} inButton />
            ) : null}
          </MemberStanding>
        </span>
        <ChangeCounts
          additions={additions}
          deletions={deletions}
          className="text-2xs @max-lg/swarm:hidden"
        />
        <MemberModel
          member={member}
          environmentId={environmentId}
          className="w-32 shrink-0 @max-xl/swarm:hidden"
        />
        <span className={numbersClassName}>{member.postCount}</span>
        <span className={numbersClassName}>
          {member.workedMs === 0 ? "–" : formatDuration(member.workedMs, messages)}
        </span>
        {counted ? (
          <span className={numbersClassName}>
            {tokens === 0 ? "–" : formatTokens(tokens, locale)}
          </span>
        ) : null}
      </button>
    </li>
  );
}

function MemberSection({
  title,
  count,
  counted,
  head = false,
  children,
}: {
  readonly title: ReactNode;
  readonly count: number;
  readonly counted: boolean;
  /** The first section also names the columns. */
  readonly head?: boolean;
  readonly children: ReactNode;
}) {
  if (count === 0) return null;
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-baseline gap-3 pe-3.5 text-xs">
        <h3 className="min-w-0 flex-1 truncate font-medium text-muted-foreground">
          {title} <span className="font-normal tabular-nums">{count}</span>
        </h3>
        {head ? (
          <>
            <span className={cn(numbersClassName, "text-2xs")}>
              <T context="column: how many posts a swarm member wrote">Posts</T>
            </span>
            <span className={cn(numbersClassName, "text-2xs")}>
              <T context="column: how long a swarm member has worked">Worked</T>
            </span>
            {counted ? (
              <span className={cn(numbersClassName, "text-2xs")}>
                <T>Tokens</T>
              </span>
            ) : null}
          </>
        ) : null}
      </div>
      <ul className="flex min-w-0 flex-col divide-y divide-border/60 overflow-hidden glass-panel rounded-xl">
        {children}
      </ul>
    </section>
  );
}

/** Everyone who is or was in the swarm: who works, who can be woken, and who has left. */
export function LiveSwarmMembers({
  members,
  groups,
  environmentId,
  words,
  pickedHandle,
  onOpenPerson,
}: {
  readonly members: ReadonlyArray<ShownMember>;
  readonly groups: ReadonlyArray<LiveSwarmGroup>;
  readonly environmentId: EnvironmentId;
  readonly words: LiveSwarmWords;
  readonly pickedHandle: string | null;
  readonly onOpenPerson: (handle: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const found =
    wanted === ""
      ? members
      : members.filter((member) =>
          [member.name, member.handle, member.role].some((text) =>
            text.toLowerCase().includes(wanted),
          ),
        );
  const { active, finished, left, standingBy } = memberSections(found);
  const counted = swarmEffort(members).tokens > 0;
  const rows = (list: ReadonlyArray<ShownMember>) =>
    list.map((member) => (
      <MemberRow
        key={member.handle}
        member={member}
        group={groups.find((group) => group.id === member.groupId)}
        environmentId={environmentId}
        words={words}
        picked={member.handle === pickedHandle}
        counted={counted}
        onOpen={onOpenPerson}
      />
    ));
  return (
    <div className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-6 px-4 pt-5 pb-10 sm:px-6">
      {members.length < SEARCH_FROM ? null : (
        <InputGroup className="max-w-sm">
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            size="sm"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={gt`Search the team`}
            aria-label={gt`Search the team`}
          />
        </InputGroup>
      )}
      {found.length === 0 ? (
        <p className="text-sm leading-6 text-muted-foreground">
          <T>Nobody in the team fits that.</T>
        </p>
      ) : null}
      <MemberSection
        title={<T context="section: swarm members at work">Active</T>}
        count={active.length}
        counted={counted}
        head
      >
        {rows(active)}
      </MemberSection>
      <MemberSection
        title={<T context="section: swarm members who can be woken">Standing by</T>}
        count={standingBy.length}
        counted={counted}
        head={active.length === 0}
      >
        {rows(standingBy)}
      </MemberSection>
      <MemberSection
        title={
          active.length + standingBy.length === 0 ? (
            <T context="the members of a swarm">The team</T>
          ) : (
            <T context="section: swarm members who finished their part">Done</T>
          )
        }
        count={finished.length}
        counted={counted}
        head={active.length + standingBy.length === 0}
      >
        {rows(finished)}
      </MemberSection>
      <MemberSection
        title={<T context="section: swarm members whose part is over">Left the team</T>}
        count={left.length}
        counted={counted}
        head={left.length === found.length}
      >
        {rows(left)}
      </MemberSection>
    </div>
  );
}
