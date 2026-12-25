import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { LIVE_SWARM_LEAD, type EnvironmentId, type LiveSwarmPost } from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { formatTokens } from "@stego-dev/shared/usageFormat";
import { T, useGT, useMessages } from "gt-react";
import { ArrowRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useTheme } from "~/hooks/useTheme";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { BotAvatar } from "../bots/BotAvatar";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { botToneStyle, FoldingText, MessageTime } from "../bots/BotMessage";
import { StoredAttachments } from "../bots/BotMessageAttachments";
import { BotRequestCards } from "../bots/BotRequestCards";
import { ChangeCounts } from "../bots/BotWorkChanges";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { DotMatrix } from "../DotMatrix";
import { Badge } from "../ui/badge";
import { Button, InlineButton } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Skeleton } from "../ui/skeleton";
import {
  changedFiles,
  isOver,
  isRunning,
  memberSections,
  swarmEffort,
  taskTally,
  workGroups,
  type LiveSwarmPhase,
  type ShownMember,
  type ShownSwarm,
} from "./liveSwarm.logic";
import { MemberFace, MemberStanding, PersonFace } from "./LiveSwarmPeople";
import { PostText } from "./LiveSwarmPost";
import { TaskBar, TaskLegend, WorkGroupCard } from "./LiveSwarmTasks";
import type { LiveSwarmWords } from "./useLiveSwarmWords";
import type { SwarmPeople } from "./useSwarmPeople";

const TEAM_AT_FIRST = 8;
const FILES_AT_FIRST = 6;
const POSTS_AT_FIRST = 4;

export interface SwarmOpeners {
  readonly onOpenPerson: (handle: string) => void;
  readonly onOpenPost: (seq: number) => void;
}

function Section({
  title,
  aside,
  children,
}: {
  readonly title: ReactNode;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-h-5 min-w-0 items-baseline justify-between gap-3">
        <h3 className="min-w-0 truncate text-xs font-medium text-muted-foreground">{title}</h3>
        {aside === undefined ? null : <span className="shrink-0 text-xs">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

/** The question the swarm cannot go on without, in full, and where to answer it. */
function OpenQuestion({
  question,
  people,
  canOperate,
  onOpenPerson,
  onOpenPost,
  onReply,
}: SwarmOpeners & {
  readonly question: LiveSwarmPost;
  readonly people: SwarmPeople;
  readonly canOperate: boolean;
  readonly onReply: (handle: string) => void;
}) {
  const gt = useGT();
  const from = question.from ?? LIVE_SWARM_LEAD;
  return (
    <section className="flex min-w-0 flex-col gap-2 glass-panel rounded-xl px-3.5 py-3">
      <header className="flex min-w-0 items-center gap-2 text-xs">
        <DotMatrix mark="answer" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {gt`${{ name: people.nameOf(from) }} asks you`}
        </span>
        <MessageTime at={question.createdAt} />
      </header>
      <PostText
        post={question}
        people={people}
        onOpenPerson={onOpenPerson}
        onOpenPost={onOpenPost}
      />
      {canOperate ? (
        <div className="flex justify-end">
          <Button size="sm-touch" onClick={() => onReply(from)}>
            <T context="verb, reply to a question">Answer</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}

/** A permission or a question a member's own engine asks, answered right here. */
function MemberRequest({
  member,
  environmentId,
  words,
  onOpenPerson,
}: {
  readonly member: ShownMember;
  readonly environmentId: EnvironmentId;
  readonly words: LiveSwarmWords;
  readonly onOpenPerson: (handle: string) => void;
}) {
  if (member.threadId === null) return null;
  return (
    <section
      style={botToneStyle(member.avatarHue)}
      className="bot-tone flex min-w-0 flex-col gap-2.5 glass-panel rounded-xl px-3.5 py-3"
    >
      <button
        type="button"
        data-swarm-member={member.handle}
        onClick={() => onOpenPerson(member.handle)}
        className="flex min-w-0 cursor-pointer items-center gap-2 rounded-md text-start text-xs outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <MemberFace member={member} className="size-6" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{member.name}</span>
        <span className="shrink-0 text-info-foreground">{words.memberState("needs_owner")}</span>
      </button>
      <BotRequestCards
        threadRef={scopeThreadRef(environmentId, member.threadId)}
        botName={member.name}
        taskId={null}
        framed={false}
      />
    </section>
  );
}

function Fact({ label, children }: { readonly label: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-3.5 py-2.5">
      <dt className="truncate text-2xs text-muted-foreground">{label}</dt>
      <dd className="truncate text-base leading-6 font-medium text-foreground tabular-nums">
        {children}
      </dd>
    </div>
  );
}

/** What it takes, at a glance. None of the numbers moves while nothing happens. */
function Facts({ view }: { readonly view: ShownSwarm }) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const { members, swarm, tasks } = view;
  const tally = taskTally(tasks);
  const effort = swarmEffort(members);
  const present = members.filter((member) => member.state !== "retired").length;
  return (
    <dl
      className={cn(
        "grid min-w-0 glass-panel divide-border/60 rounded-xl @lg/swarm:divide-x",
        effort.tokens === 0 ? "grid-cols-3" : "grid-cols-2 @lg/swarm:grid-cols-4",
      )}
    >
      <Fact label={<T context="number of finished tasks of a swarm">Tasks done</T>}>
        {tally.total === 0 ? "–" : gt`${{ done: tally.done }} of ${{ total: tally.total }}`}
      </Fact>
      {swarm.endedAt === null ? (
        <Fact label={<T context="number of swarm members at work right now">At work now</T>}>
          {gt({
            context: "how many members of a swarm are at work, of how many people",
          })`${{ working: swarm.workingCount }} of ${{ members: present }}`}
        </Fact>
      ) : (
        <Fact label={<T context="number of members a finished swarm had">Members</T>}>
          {present}
        </Fact>
      )}
      <Fact label={<T context="work time of all members of a swarm added up">Time worked</T>}>
        {effort.workedMs === 0 ? "–" : formatDuration(effort.workedMs, messages)}
      </Fact>
      {/* Not every engine says what it used. */}
      {effort.tokens === 0 ? null : (
        <Fact label={<T>Tokens</T>}>{formatTokens(effort.tokens, locale)}</Fact>
      )}
    </dl>
  );
}

function TeamRow({
  member,
  words,
  onOpenPerson,
}: {
  readonly member: ShownMember;
  readonly words: LiveSwarmWords;
  readonly onOpenPerson: (handle: string) => void;
}) {
  return (
    <li className="min-w-0 list-none">
      <button
        type="button"
        data-swarm-member={member.handle}
        onClick={() => onOpenPerson(member.handle)}
        style={botToneStyle(member.avatarHue)}
        className="bot-tone flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:min-h-11"
      >
        <MemberFace member={member} className="size-7" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className="max-w-2/3 shrink-0 truncate text-sm leading-5 font-medium text-foreground">
              {member.name}
            </span>
            <span className="min-w-0 truncate text-xs text-muted-foreground">{member.role}</span>
          </span>
          <MemberStanding member={member} words={words} listed />
        </span>
      </button>
    </li>
  );
}

function LatestPost({
  post,
  people,
  onOpenPost,
}: {
  readonly post: LiveSwarmPost;
  readonly people: SwarmPeople;
  readonly onOpenPost: (seq: number) => void;
}) {
  const from = post.from ?? LIVE_SWARM_LEAD;
  return (
    <li className="min-w-0 list-none">
      <button
        type="button"
        onClick={() => onOpenPost(post.seq)}
        className="flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 text-start outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
      >
        <PersonFace handle={from} people={people} className="mt-0.5 size-5" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-1.5 text-xs leading-5">
            <span className="max-w-1/2 shrink-0 truncate font-medium text-foreground">
              {people.nameOf(from)}
            </span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              <span aria-hidden className="pe-1">
                →
              </span>
              {people.names(post.to)}
            </span>
            <MessageTime at={post.createdAt} />
          </span>
          <span className="line-clamp-2 text-xs leading-4.5 wrap-anywhere text-muted-foreground">
            {compactBotPreviewText(post.body)}
          </span>
        </span>
      </button>
    </li>
  );
}

/** Every file the team changed, with whoever did. */
function ChangedFiles({
  view,
  people,
}: {
  readonly view: ShownSwarm;
  readonly people: SwarmPeople;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const [all, setAll] = useState(false);
  const files = changedFiles(view.members);
  if (files.length === 0) return null;
  return (
    <Section
      title={<T>Changed files</T>}
      aside={
        <ChangeCounts
          additions={files.reduce((sum, file) => sum + file.additions, 0)}
          deletions={files.reduce((sum, file) => sum + file.deletions, 0)}
        />
      }
    >
      <ul className="flex min-w-0 flex-col gap-1.5">
        {(all ? files : files.slice(0, FILES_AT_FIRST)).map((file) => (
          <li
            key={file.path}
            className="flex min-w-0 list-none items-center gap-2 text-xs leading-5 text-foreground"
          >
            <PierreEntryIcon pathValue={file.path} kind="file" theme={resolvedTheme} />
            <MiddleTruncate value={file.path} className="flex-1" />
            <ChangeCounts
              additions={file.additions}
              deletions={file.deletions}
              className="text-2xs"
            />
            <SharedTooltipTrigger
              render={<span className="flex shrink-0 -space-x-1.5" />}
              label={people.names(file.by)}
            >
              {file.by.slice(0, 3).map((handle) => {
                const person = people.find(handle);
                return person === undefined ? null : (
                  <BotAvatar key={handle} hue={person.hue} still className="size-4.5" />
                );
              })}
            </SharedTooltipTrigger>
          </li>
        ))}
      </ul>
      {files.length <= FILES_AT_FIRST ? null : (
        <span className="text-xs">
          <InlineButton tone="muted" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? gt`Show less` : gt`Show all ${{ count: files.length }}`}
          </InlineButton>
        </span>
      )}
    </Section>
  );
}

/** While the master still splits the work, two empty places stand where it will be. */
function PlanningGhosts() {
  return (
    <div aria-hidden className="grid min-w-0 gap-3 @2xl/swarm:grid-cols-2">
      {["w-28", "w-36"].map((width) => (
        <div key={width} className="flex flex-col gap-3 glass-panel rounded-xl px-3.5 py-3.5">
          <span className={cn("flex", width)}>
            <Skeleton shape="pill" className="h-3 w-full" />
          </span>
          <Skeleton shape="pill" className="h-1 w-full" />
          <Skeleton shape="pill" className="h-2.5 w-4/5" />
          <Skeleton shape="pill" className="h-2.5 w-3/5" />
        </div>
      ))}
    </div>
  );
}

/**
 * The swarm on one page: first what only the owner can settle, then what came of it, how far the
 * work is, and on the side who does what and what they last said to each other.
 */
export function LiveSwarmOverview({
  view,
  environmentId,
  phase,
  people,
  words,
  canOperate,
  onOpenPerson,
  onOpenPost,
  onShowBoard,
  onShowMembers,
  onReply,
}: SwarmOpeners & {
  readonly view: ShownSwarm;
  readonly environmentId: EnvironmentId;
  readonly phase: LiveSwarmPhase;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly canOperate: boolean;
  readonly onShowBoard: () => void;
  readonly onShowMembers: () => void;
  readonly onReply: (handle: string) => void;
}) {
  const gt = useGT();
  const { members, posts, swarm, tasks } = view;
  const over = isOver(phase);
  // Once it is over nobody waits for an answer any more.
  const question = over ? null : swarm.question;
  const tally = taskTally(tasks);
  const work = workGroups(view);
  const titleOf = (id: string) => tasks.find((task) => task.id === id)?.title ?? null;
  const asking = members.filter((member) => member.state === "needs_owner");
  const { active, finished, left, standingBy } = memberSections(members);
  const team = [...active, ...standingBy, ...finished];
  const latest = posts.filter((post) => post.from !== null).slice(-POSTS_AT_FIRST);
  const lead = members.find((member) => member.handle === LIVE_SWARM_LEAD);
  return (
    <div className="mx-auto grid w-full max-w-5xl min-w-0 items-start gap-6 px-4 pt-5 pb-10 sm:px-6 @4xl/swarm:grid-cols-[minmax(0,1fr)_18.5rem]">
      <div className="flex min-w-0 flex-col gap-6">
        {question === null && asking.length === 0 ? null : (
          <Section title={<T>Needs you</T>}>
            {question === null ? null : (
              <OpenQuestion
                question={question}
                people={people}
                canOperate={canOperate}
                onOpenPerson={onOpenPerson}
                onOpenPost={onOpenPost}
                onReply={onReply}
              />
            )}
            {asking.map((member) => (
              <MemberRequest
                key={member.handle}
                member={member}
                environmentId={environmentId}
                words={words}
                onOpenPerson={onOpenPerson}
              />
            ))}
          </Section>
        )}
        {over && swarm.report !== null ? (
          <Section title={<T>Report</T>}>
            <div
              style={lead === undefined ? undefined : botToneStyle(lead.avatarHue)}
              className="bot-tone glass-panel rounded-xl px-4 py-3.5"
            >
              <PostText
                post={{ body: swarm.report, refs: [] }}
                people={people}
                onOpenPerson={onOpenPerson}
                onOpenPost={onOpenPost}
                fold={false}
              />
            </div>
          </Section>
        ) : null}
        <Section
          title={<T context="what a swarm works toward">Goal</T>}
          aside={
            swarm.outcome === null ? undefined : (
              <Badge
                size="sm"
                variant={
                  swarm.outcome === "achieved"
                    ? "success"
                    : swarm.outcome === "partial"
                      ? "warning"
                      : "error"
                }
              >
                {swarm.outcome === "achieved" ? (
                  <T context="how well a swarm reached its goal">Reached</T>
                ) : swarm.outcome === "partial" ? (
                  <T context="how well a swarm reached its goal">Partly reached</T>
                ) : (
                  <T context="how well a swarm reached its goal">Not reached</T>
                )}
              </Badge>
            )
          }
        >
          <div className="flex min-w-0 flex-col gap-2.5 text-sm leading-relaxed text-foreground">
            <FoldingText text={swarm.goal} />
            {swarm.attachments === undefined || swarm.attachments.length === 0 ? null : (
              <StoredAttachments
                attachments={swarm.attachments}
                environmentId={environmentId}
                align="start"
              />
            )}
          </div>
        </Section>
        <Facts view={view} />
        <Section title={<T context="heading over the tasks of a swarm">The work</T>}>
          {swarm.summary === null ? null : (
            <p className="text-sm leading-relaxed text-pretty wrap-anywhere text-foreground">
              {swarm.summary}
            </p>
          )}
          {tally.total === 0 ? null : (
            <div className="flex min-w-0 flex-col gap-2.5">
              <TaskBar tally={tally} />
              <TaskLegend tally={tally} words={words} />
            </div>
          )}
          {work.length > 0 ? (
            <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] items-start gap-3">
              {work.map((entry) => (
                <WorkGroupCard
                  key={entry.group?.id ?? ""}
                  work={entry}
                  moving={isRunning(swarm) && !swarm.stalled}
                  people={people}
                  words={words}
                  titleOf={titleOf}
                  onOpenPerson={onOpenPerson}
                />
              ))}
            </div>
          ) : phase === "planning" ? (
            <>
              <p className="flex min-w-0 items-center gap-2 text-xs leading-5 text-muted-foreground">
                <DotMatrix mark="writing" />
                {gt`${{ bot: people.nameOf(LIVE_SWARM_LEAD) }} is splitting the goal into work for the team`}
              </p>
              <PlanningGhosts />
            </>
          ) : (
            <p className="text-xs leading-5 text-muted-foreground">
              <T>This swarm has no list of tasks.</T>
            </p>
          )}
        </Section>
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        <Section
          title={<T context="the members of a swarm">The team</T>}
          aside={
            team.length + left.length <= TEAM_AT_FIRST ? undefined : (
              <InlineButton tone="muted" onClick={onShowMembers}>
                {gt({
                  context: "opens the list of all members of a swarm",
                })`Show all ${{ count: team.length + left.length }}`}
              </InlineButton>
            )
          }
        >
          <ul className="-mx-2 flex min-w-0 flex-col gap-0.5">
            {team.slice(0, TEAM_AT_FIRST).map((member) => (
              <TeamRow
                key={member.handle}
                member={member}
                words={words}
                onOpenPerson={onOpenPerson}
              />
            ))}
          </ul>
        </Section>
        {latest.length === 0 ? null : (
          <Section
            title={<T>Latest on the board</T>}
            aside={
              <InlineButton tone="muted" onClick={onShowBoard}>
                <T>Open the board</T>
                <ArrowRightIcon aria-hidden className="size-3" />
              </InlineButton>
            }
          >
            <ul className="-mx-2 flex min-w-0 flex-col gap-0.5">
              {latest.toReversed().map((post) => (
                <LatestPost key={post.seq} post={post} people={people} onOpenPost={onOpenPost} />
              ))}
            </ul>
          </Section>
        )}
        <ChangedFiles view={view} people={people} />
      </div>
    </div>
  );
}
