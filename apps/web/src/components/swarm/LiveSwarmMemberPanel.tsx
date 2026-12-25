import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import {
  LIVE_SWARM_LEAD,
  type EnvironmentId,
  type LiveSwarmGroup,
  type LiveSwarmPost,
  type LiveSwarmTask,
  type ProjectId,
  type ThreadId,
} from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { formatTokens } from "@stego-dev/shared/usageFormat";
import { T, useGT, useMessages } from "gt-react";
import {
  CircleStopIcon,
  EllipsisIcon,
  ListTreeIcon,
  MessageSquareTextIcon,
  RotateCcwIcon,
  SendIcon,
  UserMinusIcon,
  XIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useTheme } from "~/hooks/useTheme";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { useQuietThreadProjection, useTimelineVisibleTurnItems } from "~/state/entities";
import { BotAvatar } from "../bots/BotAvatar";
import { WorkElapsed } from "../bots/BotLiveTurn";
import { botToneStyle, enableMotionAfterPaint, FoldingText, MessageTime } from "../bots/BotMessage";
import { BotModelPicker } from "../bots/BotModelPicker";
import { BotRequestCards } from "../bots/BotRequestCards";
import { ChangeCounts } from "../bots/BotWorkChanges";
import { BotWorkEmpty } from "../bots/BotWorkEmpty";
import { RailMark, RailRow, WorkStepList } from "../bots/BotWorkSteps";
import { PierreEntryIcon } from "../chat/PierreEntryIcon";
import { DotMatrix } from "../DotMatrix";
import { SegmentedTabs } from "../Segmented";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { MiddleTruncate } from "../ui/middle-truncate";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { memberFace, memberMark, taskMarks, type ShownMember } from "./liveSwarm.logic";
import { MemberStanding } from "./LiveSwarmPeople";
import { PostText } from "./LiveSwarmPost";
import type { LiveSwarmActions } from "./useLiveSwarmActions";
import type { LiveSwarmWords } from "./useLiveSwarmWords";
import type { SwarmPeople } from "./useSwarmPeople";

type Tab = "part" | "steps";

function Section({ title, children }: { readonly title: ReactNode; readonly children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
      {children}
    </section>
  );
}

/** Where the member stands between two steps of its engine. */
function StandingRow({
  member,
  words,
  environmentId,
}: {
  readonly member: ShownMember;
  readonly words: LiveSwarmWords;
  readonly environmentId: EnvironmentId;
}) {
  const label = words.member(member);
  return (
    <RailRow
      mark={
        <RailMark>
          <DotMatrix mark={memberMark(member)} />
        </RailMark>
      }
    >
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span key={label} className="text-secondary-label motion-safe:animate-label-in">
          {label}
        </span>
        {member.state === "working" ? (
          <WorkElapsed startedAt={member.stateSince} environmentId={environmentId} />
        ) : null}
      </span>
    </RailRow>
  );
}

/** Everything the member did, step by step, from its own thread. */
function MemberSteps({
  member,
  threadId,
  environmentId,
  workspaceRoot,
  words,
}: {
  readonly member: ShownMember;
  readonly threadId: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly words: LiveSwarmWords;
}) {
  const threadRef = scopeThreadRef(environmentId, threadId);
  const structure = useQuietThreadProjection(threadRef);
  const rows = useTimelineVisibleTurnItems(threadRef);
  if (structure === null) {
    return (
      <BotWorkEmpty icon={<Spinner size="sm" />}>
        <T>Execution detail has not loaded yet.</T>
      </BotWorkEmpty>
    );
  }
  return (
    <WorkStepList
      rows={rows.filter(({ item }) => item.type !== "user_message")}
      hue={member.avatarHue}
      live={member.state === "working"}
      workspaceRoot={workspaceRoot}
      last={<StandingRow member={member} words={words} environmentId={environmentId} />}
    />
  );
}

/** Why it does not go on, in its engine's own words, and the way out. */
function Trouble({
  member,
  words,
  actions,
}: {
  readonly member: ShownMember;
  readonly words: LiveSwarmWords;
  readonly actions: LiveSwarmActions;
}) {
  const paused = member.state === "paused";
  return (
    <section className="flex min-w-0 flex-col gap-2 glass-panel rounded-xl px-3.5 py-3">
      <p className="flex min-w-0 items-center gap-2 text-xs font-medium text-foreground">
        <DotMatrix mark={memberMark(member)} />
        <span className="min-w-0">{words.member(member)}</span>
      </p>
      {member.failure === null ? null : (
        <p
          role={paused ? undefined : "alert"}
          className="max-h-40 overflow-y-auto text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground"
        >
          {member.failure}
        </p>
      )}
      <p className="text-xs leading-5 text-pretty text-muted-foreground">
        {paused ? (
          <T>Another model or account lets it go on right away.</T>
        ) : (
          <T>It can try the same turn again, or go on with another model.</T>
        )}
      </p>
      {actions.canOperate ? (
        <div className="flex justify-end">
          <Button
            size="sm-touch"
            variant="outline"
            disabled={actions.busy !== null}
            onClick={() => void actions.retry(member.handle)}
          >
            {actions.busy === `retry:${member.handle}` ? (
              <Spinner size="xs" />
            ) : (
              <RotateCcwIcon aria-hidden />
            )}
            <T>Try again</T>
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function MemberFiles({ member }: { readonly member: ShownMember }) {
  const { resolvedTheme } = useTheme();
  const { files, paths } = member;
  return (
    <>
      {files.length === 0 ? null : (
        <Section title={<T>Changed files</T>}>
          <ul className="flex min-w-0 flex-col gap-1.5">
            {files.map((file) => (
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
              </li>
            ))}
          </ul>
        </Section>
      )}
      {paths.length === 0 ? null : (
        <Section title={<T>Only it changes these</T>}>
          <ul className="flex min-w-0 flex-wrap gap-1.5">
            {paths.map((path) => (
              <li
                key={path}
                className="max-w-full list-none truncate rounded-md bg-foreground/5 px-1.5 py-0.5 font-mono text-2xs leading-4 text-secondary-label"
              >
                {path}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function MemberPart({
  member,
  tasks,
  posts,
  people,
  words,
  goal,
  environmentId,
  projectId,
  actions,
  onOpenPerson,
  onOpenPost,
}: {
  readonly member: ShownMember;
  readonly tasks: ReadonlyArray<LiveSwarmTask>;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly goal: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly actions: LiveSwarmActions;
  readonly onOpenPerson: (handle: string) => void;
  readonly onOpenPost: (seq: number) => void;
}) {
  const messages = useMessages();
  const locale = useFormattingLocale();
  const { handle } = member;
  const lead = handle === LIVE_SWARM_LEAD;
  const brief = posts.findLast((post) => post.kind === "brief" && post.to.includes(handle));
  const own = tasks.filter((task) => task.owner === handle);
  const tokens = member.inputTokens + member.outputTokens;
  const facts = [
    {
      key: "worked",
      label: <T context="column: how long a swarm member has worked">Worked</T>,
      value: member.workedMs === 0 ? "–" : formatDuration(member.workedMs, messages),
    },
    {
      key: "turns",
      label: <T context="how many times a swarm member was woken and worked">Turns</T>,
      value: member.turnCount,
    },
    {
      key: "posts",
      label: <T context="column: how many posts a swarm member wrote">Posts</T>,
      value: member.postCount,
    },
    ...(tokens === 0
      ? []
      : [{ key: "tokens", label: <T>Tokens</T>, value: formatTokens(tokens, locale) }]),
  ];
  return (
    <div className="flex min-w-0 flex-col gap-5 px-4 pt-1 pb-5">
      {member.state === "needs_owner" && member.threadId !== null ? (
        <BotRequestCards
          threadRef={scopeThreadRef(environmentId, member.threadId)}
          botName={member.name}
          taskId={null}
          fallback={<Spinner size="sm" />}
        />
      ) : null}
      {member.state === "failed" || member.state === "paused" ? (
        <Trouble member={member} words={words} actions={actions} />
      ) : null}
      <dl className="grid min-w-0 grid-cols-4 gap-2">
        {facts.map(({ key, label, value }) => (
          <div key={key} className="flex min-w-0 flex-col">
            <dt className="truncate text-2xs leading-4 text-muted-foreground">{label}</dt>
            <dd className="truncate text-sm leading-5 font-medium text-foreground tabular-nums">
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <Section title={<T>Model</T>}>
        <span className="flex min-w-0">
          <BotModelPicker
            framed
            environmentId={environmentId}
            projectId={projectId}
            value={member.modelSelection}
            disabled={!actions.canOperate || actions.busy !== null || member.retiredAt !== null}
            onChange={(selection) => {
              // A member always runs on something: "automatic" would be the master's own model.
              if (selection !== null) void actions.changeModel(handle, selection);
            }}
          />
        </span>
      </Section>
      <Section title={lead ? <T context="what a swarm works toward">Goal</T> : <T>Assignment</T>}>
        {lead ? (
          <div className="text-sm leading-relaxed text-foreground">
            <FoldingText text={goal} />
          </div>
        ) : brief === undefined ? (
          <p className="text-xs leading-5 text-muted-foreground">
            <T>It hears what to do when the team starts.</T>
          </p>
        ) : (
          <PostText
            post={brief}
            people={people}
            onOpenPerson={onOpenPerson}
            onOpenPost={onOpenPost}
          />
        )}
      </Section>
      {own.length === 0 ? null : (
        <Section title={<T>Tasks</T>}>
          <ul className="flex min-w-0 flex-col gap-1.5">
            {own.map((task) => (
              <li key={task.id} className="flex min-w-0 list-none items-start gap-2">
                <DotMatrix
                  mark={taskMarks[task.state]}
                  still={member.state !== "working"}
                  className="mt-0.5"
                />
                <span
                  className={cn(
                    "min-w-0 text-sm leading-5 wrap-anywhere",
                    task.state === "done" || task.state === "dropped"
                      ? "text-muted-foreground"
                      : "text-foreground",
                  )}
                >
                  {task.title}
                  <span className="sr-only">{`, ${words.task(task.state)}`}</span>
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <MemberFiles member={member} />
      {member.lastWords === null || member.lastWords === "" ? null : (
        <Section title={<T>What it said last</T>}>
          <PostText
            post={{ body: member.lastWords, refs: [] }}
            people={people}
            onOpenPerson={onOpenPerson}
            onOpenPost={onOpenPost}
          />
        </Section>
      )}
      <p className="flex min-w-0 items-baseline gap-1.5 text-2xs text-muted-foreground">
        <T>Joined</T>
        <MessageTime at={member.joinedAt} />
      </p>
    </div>
  );
}

/** One member beside the swarm: what it is there for, every step it took, and how to steer it. */
export function LiveSwarmMemberPanel({
  member,
  group,
  tasks,
  posts,
  people,
  words,
  goal,
  environmentId,
  projectId,
  workspaceRoot,
  actions,
  canWrite,
  onClose,
  onWrite,
  onShowPosts,
  onOpenPerson,
  onOpenPost,
}: {
  readonly member: ShownMember;
  readonly group: LiveSwarmGroup | undefined;
  readonly tasks: ReadonlyArray<LiveSwarmTask>;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly goal: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string | undefined;
  readonly actions: LiveSwarmActions;
  readonly canWrite: boolean;
  readonly onClose: () => void;
  readonly onWrite: (handle: string) => void;
  readonly onShowPosts: (handle: string) => void;
  readonly onOpenPerson: (handle: string) => void;
  readonly onOpenPost: (seq: number) => void;
}) {
  const gt = useGT();
  const id = useId();
  const [tab, setTab] = useState<Tab>("part");
  const { handle, state } = member;
  // Of a finished team only the master is still there to be written to.
  const present = member.retiredAt === null;
  const active = state === "working" || state === "needs_owner";
  const closeLabel = gt`Close`;
  return (
    <div
      style={botToneStyle(member.avatarHue)}
      className="bot-tone @container flex min-h-0 min-w-0 flex-1 flex-col bg-card text-card-foreground"
    >
      <header className="flex shrink-0 flex-col gap-3 px-4 pt-3 pb-3">
        <div className="flex min-w-0 items-start gap-3">
          <BotAvatar
            hue={member.avatarHue}
            face={memberFace(member)}
            still={state !== "working" && state !== "starting"}
            large
            className="size-14"
          />
          <div className="flex min-w-0 flex-1 flex-col pt-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <h3 className="min-w-0 truncate text-base leading-6 font-medium text-foreground">
                {member.name}
              </h3>
              {group === undefined ? null : (
                <Badge size="sm" variant="secondary" className="max-w-28 min-w-0 shrink">
                  <span className="truncate">{group.name}</span>
                </Badge>
              )}
            </div>
            {member.role === "" ? null : (
              <p className="line-clamp-2 text-xs leading-4.5 text-pretty text-muted-foreground">
                {member.role}
              </p>
            )}
          </div>
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-sm"
                aria-label={closeLabel}
                onClick={onClose}
              />
            }
            label={closeLabel}
          >
            <XIcon aria-hidden />
          </SharedTooltipTrigger>
        </div>
        <div className="flex min-h-7 min-w-0 items-center gap-2">
          <MemberStanding member={member} words={words} className="flex-1">
            {active ? (
              <WorkElapsed startedAt={member.stateSince} environmentId={environmentId} />
            ) : null}
          </MemberStanding>
          {canWrite && present ? (
            <Button size="sm-touch" variant="outline" onClick={() => onWrite(handle)}>
              <SendIcon aria-hidden />
              <T context="verb, send a message to a swarm member">Write</T>
            </Button>
          ) : null}
          {actions.canOperate && active ? (
            <Button
              size="sm-touch"
              variant="outline"
              disabled={actions.busy !== null}
              onClick={() => void actions.interrupt(handle)}
            >
              {actions.busy === `interrupt:${handle}` ? (
                <Spinner size="xs" />
              ) : (
                <CircleStopIcon aria-hidden />
              )}
              <T>Stop</T>
            </Button>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost-muted"
                  aria-label={gt`More for ${{ name: member.name }}`}
                />
              }
            >
              <EllipsisIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={() => onShowPosts(handle)}>
                <MessageSquareTextIcon aria-hidden />
                <T>Show its posts</T>
              </MenuItem>
              {actions.canOperate && present && handle !== LIVE_SWARM_LEAD ? (
                <>
                  <MenuSeparator />
                  <MenuItem
                    variant="destructive"
                    onClick={() => void actions.retire(handle, member.name)}
                  >
                    <UserMinusIcon aria-hidden />
                    <T>Take off the team</T>
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
        </div>
        <SegmentedTabs
          size="sm"
          label={gt`Sections about ${{ name: member.name }}`}
          idPrefix={id}
          value={tab}
          onChange={setTab}
          tabs={[
            {
              value: "part",
              label: gt({ context: "tab: what a swarm member is there for" })`Its part`,
            },
            { value: "steps", label: gt({ context: "tab: every step of its work" })`Steps` },
          ]}
        />
      </header>
      <div
        key={`${handle}:${tab}`}
        ref={enableMotionAfterPaint}
        role="tabpanel"
        id={`${id}-${tab}-panel`}
        aria-labelledby={`${id}-${tab}-tab`}
        className={cn(
          "min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain",
          // Reversed, the scroller rests at the newest step and stays there as steps are added.
          tab === "steps" && "flex flex-col-reverse",
        )}
      >
        <div className={cn("min-w-0 motion-safe:animate-step-in", tab === "steps" && "mb-auto")}>
          {tab === "part" ? (
            <MemberPart
              member={member}
              tasks={tasks}
              posts={posts}
              people={people}
              words={words}
              goal={goal}
              environmentId={environmentId}
              projectId={projectId}
              actions={actions}
              onOpenPerson={onOpenPerson}
              onOpenPost={onOpenPost}
            />
          ) : member.threadId === null ? (
            <BotWorkEmpty icon={<ListTreeIcon aria-hidden />}>
              <T>It has not started yet, so there are no steps.</T>
            </BotWorkEmpty>
          ) : (
            <MemberSteps
              member={member}
              threadId={member.threadId}
              environmentId={environmentId}
              workspaceRoot={workspaceRoot}
              words={words}
            />
          )}
        </div>
      </div>
    </div>
  );
}
