import type { Bot, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useGT, useMessages } from "gt-react";
import type { MouseEventHandler, ReactNode } from "react";

import { useLiveSwarmMenu } from "../swarm/useLiveSwarmActions";
import { cn } from "~/lib/utils";
import { useThreadShell } from "~/state/entities";
import { formatCompactRelativeTime } from "../../timestampFormat";
import { DotMatrix } from "../DotMatrix";
import { isUnderWay, needsOwner } from "../swarm/liveSwarm.logic";
import { FaceStack, PhaseMark, PhaseWord } from "../swarm/LiveSwarmPeople";
import { useLiveSwarmWords } from "../swarm/useLiveSwarmWords";
import { BotAvatar } from "./BotAvatar";
import { settledReplyText } from "./BotConversation.logic";
import { useBotWaitText } from "./BotFailure";
import { learnHeading } from "./botKnowledge.logic";
import { WorkElapsed } from "./BotLiveTurn";
import { botToneStyle } from "./BotMessage";
import { BotOutcomeMark, useBotOutcome } from "./BotOutcome";
import {
  latestBotWords,
  type HomeAttention,
  type HomeHire,
  type HomeLearn,
  type HomeSwarm,
  type HomeWork,
} from "./BotsHome.logic";
import { compactBotPreviewText } from "./BotStatus.logic";

export function HomeSection({
  title,
  count,
  children,
}: {
  readonly title: string;
  readonly count?: number;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="flex items-baseline gap-1.5 px-2 text-xs leading-5 font-medium text-muted-foreground">
        {title}
        {count === undefined ? null : <span className="font-normal tabular-nums">{count}</span>}
      </h2>
      {children}
    </section>
  );
}

export const homeRowClassName =
  "flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-2 text-start pointer-coarse:py-3";

/** One thing the team holds: how it stands, what it is, and whose it is. */
function HomeRow({
  bot,
  mark,
  title,
  aside,
  team,
  onOpen,
  onContextMenu,
  children,
}: {
  readonly bot: Bot;
  readonly mark: ReactNode;
  readonly title: ReactNode;
  readonly aside: ReactNode;
  /** Everyone's faces, when it is not the work of this bot alone. */
  readonly team?: ReactNode;
  readonly onOpen: () => void;
  readonly onContextMenu: MouseEventHandler;
  /** A second line, for what is worth more than a title. */
  readonly children?: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      onContextMenu={onContextMenu}
      style={botToneStyle(bot.avatarHue)}
      className={cn(
        "bot-tone cursor-pointer outline-hidden transition-colors duration-150 hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
        homeRowClassName,
      )}
    >
      <span className="flex h-5 shrink-0 items-center">{mark}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm leading-5 text-foreground">{title}</span>
        {children}
      </span>
      <span className="flex h-5 shrink-0 items-center gap-2 text-2xs text-muted-foreground tabular-nums">
        {aside}
        <span className="sr-only">{bot.name}</span>
        {team ?? <BotAvatar hue={bot.avatarHue} still className="size-4.5" />}
      </span>
    </button>
  );
}

const detailClassName = "text-xs leading-5 text-muted-foreground";

/** A bot that cannot go on without its owner, with what it is asking already readable. */
export function HomeAttentionRow({
  row,
  bot,
  nowMs,
  onOpen,
  onContextMenu,
}: {
  readonly row: HomeAttention;
  readonly bot: Bot;
  readonly nowMs: number;
  readonly onOpen: () => void;
  readonly onContextMenu: MouseEventHandler;
}) {
  const gt = useGT();
  const messages = useMessages();
  const decision = row.kind === "plan" || row.kind === "permission";
  const label =
    row.kind === "plan"
      ? gt`Plan ready for approval`
      : row.kind === "permission"
        ? gt`Needs your permission`
        : gt`Answer needed`;
  const question =
    compactBotPreviewText(row.question) ??
    (row.kind === "plan"
      ? gt`I couldn't write a usable plan, so I haven't started.`
      : row.kind === "permission"
        ? gt`It needs your permission before it can go on.`
        : gt`It has a question before it can go on.`);
  return (
    <HomeRow
      bot={bot}
      mark={<DotMatrix mark={decision ? "approve" : "answer"} />}
      title={row.title ?? gt`Look around scan`}
      aside={formatCompactRelativeTime(row.at, nowMs, messages)}
      onOpen={onOpen}
      onContextMenu={onContextMenu}
    >
      <span className={cn("line-clamp-2 wrap-anywhere", detailClassName)}>
        <span className={decision ? "text-warning-foreground" : "text-info-foreground"}>
          {label}
        </span>
        {` · ${question}`}
      </span>
    </HomeRow>
  );
}

/**
 * A bot that wants one more on the team, or to keep something. It is answered in the chat of the one
 * that asks.
 */
export function HomeRequestRow({
  row,
  bot,
  nowMs,
  onOpen,
  onContextMenu,
}: {
  readonly row: HomeHire | HomeLearn;
  readonly bot: Bot;
  readonly nowMs: number;
  readonly onOpen: () => void;
  readonly onContextMenu: MouseEventHandler;
}) {
  const gt = useGT();
  const messages = useMessages();
  const about =
    row.kind === "hire"
      ? row.request.why
      : row.request.learn.outside === true
        ? null
        : row.request.title;
  return (
    <HomeRow
      bot={bot}
      mark={<DotMatrix mark="approve" />}
      title={
        row.kind === "hire"
          ? gt`Wants to add ${{ bot: row.request.hire.name }}`
          : learnHeading(bot.name, row.request.learn, messages)
      }
      aside={formatCompactRelativeTime(row.at, nowMs, messages)}
      onOpen={onOpen}
      onContextMenu={onContextMenu}
    >
      <span className={cn("line-clamp-2 wrap-anywhere", detailClassName)}>
        <span className="text-warning-foreground">{gt`Approval needed`}</span>
        {about === null ? null : ` · ${about}`}
      </span>
    </HomeRow>
  );
}

/** A bot at work: what it was asked, the last thing it said, and how long it has been. */
export function HomeWorkingRow({
  row,
  bot,
  environmentId,
  onOpen,
  onContextMenu,
}: {
  readonly row: HomeWork;
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly onOpen: () => void;
  readonly onContextMenu: MouseEventHandler;
}) {
  const gt = useGT();
  const shell = useThreadShell(
    row.threadId === null ? null : { environmentId, threadId: row.threadId },
  );
  const waitText = useBotWaitText(row.task);
  const words =
    waitText ??
    compactBotPreviewText(latestBotWords(shell, row.startedAt)) ??
    (row.kind === "planning"
      ? gt`Writing a plan`
      : row.kind === "reviewing"
        ? gt({ context: "a bot is checking finished work" })`Reviewing`
        : row.kind === "looking-around"
          ? gt({ context: "a bot scans the project by itself" })`Looking around`
          : gt({ context: "bot sidebar row status" })`Working`);
  return (
    <HomeRow
      bot={bot}
      mark={
        <DotMatrix
          mark={
            waitText !== null
              ? "paused"
              : row.kind === "planning"
                ? "writing"
                : row.kind === "working"
                  ? "working"
                  : "scanning"
          }
        />
      }
      title={row.title ?? gt`Look around scan`}
      aside={
        row.startedAt === null ? null : (
          <WorkElapsed startedAt={row.startedAt} environmentId={environmentId} inButton />
        )
      }
      onOpen={onOpen}
      onContextMenu={onContextMenu}
    >
      <span key={words} className={cn("truncate motion-safe:animate-label-in", detailClassName)}>
        {words}
      </span>
    </HomeRow>
  );
}

/** A swarm wherever it stands: asking, at work or over. */
export function HomeSwarmRow({
  row: { at, phase, swarm },
  bot,
  nowMs,
  environmentId,
  onOpen,
}: {
  readonly row: HomeSwarm;
  readonly bot: Bot;
  readonly nowMs: number;
  readonly environmentId: EnvironmentId;
  readonly onOpen: () => void;
}) {
  const messages = useMessages();
  const words = useLiveSwarmWords();
  const line = words.line(swarm, phase);
  const openMenu = useLiveSwarmMenu(environmentId, swarm);
  return (
    <HomeRow
      onContextMenu={openMenu}
      bot={bot}
      mark={<PhaseMark phase={phase} />}
      title={swarm.title}
      aside={
        isUnderWay(phase) && !needsOwner(phase) ? (
          <WorkElapsed startedAt={at} environmentId={environmentId} inButton />
        ) : (
          formatCompactRelativeTime(at, nowMs, messages)
        )
      }
      team={<FaceStack swarm={swarm} most={4} faceClassName="size-4.5" />}
      onOpen={onOpen}
    >
      <span
        className={cn(
          needsOwner(phase) ? "line-clamp-2 wrap-anywhere" : "truncate",
          detailClassName,
        )}
      >
        <PhaseWord phase={phase} words={words} />
        {line === null ? null : ` · ${line}`}
      </span>
    </HomeRow>
  );
}

export function HomeQueuedRow({
  bot,
  task,
  title,
  onOpen,
  onContextMenu,
}: {
  readonly bot: Bot;
  readonly task: BotTask;
  readonly title: string;
  readonly onOpen: () => void;
  readonly onContextMenu: MouseEventHandler;
}) {
  const waitText = useBotWaitText(task);
  return (
    <HomeRow
      bot={bot}
      mark={<DotMatrix mark={waitText === null ? "queued" : "paused"} />}
      title={title}
      aside={null}
      onOpen={onOpen}
      onContextMenu={onContextMenu}
    >
      {waitText === null ? null : (
        <span className={cn("truncate", detailClassName)}>{waitText}</span>
      )}
    </HomeRow>
  );
}

export function HomeFinishedRow({
  bot,
  task,
  title,
  nowMs,
  onOpen,
  onContextMenu,
}: {
  readonly bot: Bot;
  readonly task: BotTask;
  readonly title: string;
  readonly nowMs: number;
  readonly onOpen: () => void;
  readonly onContextMenu: MouseEventHandler;
}) {
  const messages = useMessages();
  const outcome = useBotOutcome(task, false);
  const reply = compactBotPreviewText(settledReplyText(task));
  return (
    <HomeRow
      bot={bot}
      mark={<BotOutcomeMark tone={outcome?.tone ?? "neutral"} />}
      title={
        <>
          {title}
          {outcome === null ? null : <span className="sr-only">{`, ${outcome.label}`}</span>}
          {reply === null ? null : (
            <span className="ps-2 text-xs text-muted-foreground">{reply}</span>
          )}
        </>
      }
      aside={formatCompactRelativeTime(task.completedAt ?? task.createdAt, nowMs, messages)}
      onOpen={onOpen}
      onContextMenu={onContextMenu}
    />
  );
}
