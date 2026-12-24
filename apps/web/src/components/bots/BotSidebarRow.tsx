import type { Bot, BotId, BotTask } from "@stego-dev/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { HomeIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import type { BotActivity } from "~/state/bots";
import { formatCompactRelativeTime } from "../../timestampFormat";
import { needsOwner } from "../swarm/liveSwarm.logic";
import { BotAvatar } from "./BotAvatar";
import { taskTitle } from "./BotConversation.logic";
import { botToneStyle } from "./BotMessage";
import { botLine } from "./botRecipes";
import { BotMasterTag, BotStatusMark } from "./BotStatus";
import { classifyBotStatus, compactBotPreviewText, waitsForOwner } from "./BotStatus.logic";

const rowClassName =
  "relative flex w-full min-w-0 cursor-pointer items-center gap-2.5 overflow-hidden rounded-lg px-(--sidebar-row-content-inset) py-2 text-left outline-hidden transition-colors duration-150 not-data-active:hover:bg-sidebar-row-hover/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none";

/** The team's room, first in the list so the highlight can travel to it like to any bot. */
export function BotHomeRow({
  active,
  known,
  workingCount,
  waitingCount,
  onActivate,
}: {
  readonly active: boolean;
  /** False until the bots have loaded, so an unanswered server is not called quiet. */
  readonly known: boolean;
  readonly workingCount: number;
  readonly waitingCount: number;
  readonly onActivate: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      data-active={active || undefined}
      data-highlight-key="home"
      aria-current={active ? "page" : undefined}
      onClick={onActivate}
      className={cn(rowClassName, "min-h-8 py-1 pointer-coarse:min-h-11")}
    >
      <HomeIcon aria-hidden className="size-4 shrink-0 text-(--sidebar-icon-color)" />
      <span className="min-w-0 flex-1 truncate text-sm leading-5 text-sidebar-foreground">
        {gt({ context: "bot sidebar home row" })`Home`}
      </span>
      {!known || (waitingCount === 0 && workingCount === 0) ? null : (
        <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums">
          {waitingCount > 0
            ? gt`${plural(
                { count: waitingCount },
                {
                  one: part`${{ count: waitingCount }} waiting for you`,
                  other: part`${{ count: waitingCount }} waiting for you`,
                },
              )}`
            : gt`${plural(
                { count: workingCount },
                {
                  one: part`${{ count: workingCount }} bot working`,
                  other: part`${{ count: workingCount }} bots working`,
                },
              )}`}
        </span>
      )}
    </button>
  );
}

/** One teammate, laid out like a conversation in a messenger: who, what was last said, and when. */
export function BotSidebarRow({
  bot,
  activity,
  allTasks,
  archived = false,
  statusKnown = true,
  unread,
  nowMs,
  isRouteActive = false,
  compact = false,
  onActivate,
  onContextMenu,
}: {
  readonly bot: Bot;
  readonly activity: BotActivity | undefined;
  readonly allTasks: ReadonlyArray<BotTask>;
  readonly archived?: boolean;
  readonly statusKnown?: boolean;
  readonly unread: number;
  readonly nowMs: number;
  readonly isRouteActive?: boolean;
  /** Shorter, for a list that shares its sidebar with something else. */
  readonly compact?: boolean;
  readonly onActivate: (botId: BotId) => void;
  readonly onContextMenu?: ((bot: Bot, event: React.MouseEvent) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const status = archived || !statusKnown ? "idle" : classifyBotStatus(activity);
  const attention = waitsForOwner(status);
  const working = status === "working";
  const latest = activity?.latest ?? null;
  const failed = status === "idle" && latest?.status === "failed";
  const reply = compactBotPreviewText(latest?.replyExcerpt ?? latest?.outcomeDetail?.summary);
  // What the row is about right now, which is not always the newest thing in line.
  const runningTask = () => {
    const own = allTasks.filter((task) => task.botId === bot.id);
    return (
      own.find((task) => task.status === "active" || task.status === "planning") ??
      own.find((task) => task.status === "queued") ??
      null
    );
  };
  const subject = attention ? (activity?.pending ?? null) : working ? runningTask() : latest;
  const swarm = activity?.swarm ?? null;
  const subjectText =
    subject !== null
      ? compactBotPreviewText(taskTitle(subject, allTasks))
      : swarm !== null && (working || (attention && needsOwner(swarm.phase)))
        ? swarm.title
        : null;
  const fromOwner =
    subject !== null &&
    subject.kind !== "review" &&
    subject.delegatedByTaskId === undefined &&
    subject.reportForTaskId === undefined;
  const statusText =
    status === "approval"
      ? gt({ context: "bot sidebar row status" })`Needs approval`
      : status === "answer"
        ? gt({ context: "bot sidebar row status" })`Answer needed`
        : status === "stuck"
          ? gt({ context: "state of a swarm that cannot go on alone" })`Stuck`
          : working
            ? gt({ context: "bot sidebar row status" })`Working`
            : failed
              ? gt({ context: "bot sidebar row status" })`Failed`
              : null;
  const at = latest?.completedAt ?? latest?.startedAt ?? latest?.createdAt ?? null;
  const label = [
    archived ? gt`${{ bot: bot.name }} (archived)` : bot.name,
    ...(bot.role === "master" ? [gt({ context: "bot sidebar master role" })`master`] : []),
    ...(statusText === null ? [] : [statusText]),
    ...(unread > 0 && !isRouteActive
      ? [
          gt`${plural(
            { count: unread },
            {
              one: part`${{ count: unread }} new reply`,
              other: part`${{ count: unread }} new replies`,
            },
          )}`,
        ]
      : []),
  ].join(", ");
  const showUnread = unread > 0 && !isRouteActive && !attention && !archived;

  return (
    <button
      type="button"
      data-active={isRouteActive || undefined}
      data-highlight-key={bot.id}
      aria-label={label}
      aria-current={isRouteActive ? "page" : undefined}
      onClick={() => onActivate(bot.id)}
      onContextMenu={
        onContextMenu === undefined
          ? undefined
          : (event) => {
              event.preventDefault();
              onContextMenu(bot, event);
            }
      }
      style={botToneStyle(bot.avatarHue)}
      className={cn(
        rowClassName,
        "bot-tone",
        compact ? "min-h-12 py-1.5" : "min-h-13",
        archived && "opacity-55",
      )}
    >
      <BotAvatar
        hue={bot.avatarHue}
        activity={activity}
        face={archived ? "sleeping" : undefined}
        still={archived}
        className={compact ? "size-7" : "size-8"}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "min-w-0 truncate text-sm leading-5 text-sidebar-foreground",
              showUnread && "font-medium",
            )}
          >
            {bot.name}
          </span>
          {bot.role === "master" ? <BotMasterTag name={bot.name} /> : null}
          {at === null ? null : (
            <time
              dateTime={at}
              className="ml-auto shrink-0 ps-1 text-2xs text-sidebar-muted-foreground tabular-nums"
            >
              {formatCompactRelativeTime(at, nowMs, messages)}
            </time>
          )}
        </span>
        <span className="flex h-4.5 min-w-0 items-center gap-1.5 text-xs leading-4.5 text-sidebar-muted-foreground">
          {status !== "idle" || failed ? (
            <BotStatusMark status={status === "idle" ? "failed" : status} />
          ) : null}
          <span className={cn("min-w-0 flex-1 truncate", showUnread && "text-sidebar-foreground")}>
            {attention || failed ? (
              <>
                <span
                  className={
                    status === "approval" || status === "stuck"
                      ? "text-warning-foreground"
                      : failed
                        ? "text-error-foreground"
                        : "text-info-foreground"
                  }
                >
                  {statusText}
                </span>
                {subjectText === null ? null : ` · ${subjectText}`}
              </>
            ) : working ? (
              (subjectText ?? statusText)
            ) : reply !== null ? (
              reply
            ) : subjectText !== null ? (
              fromOwner ? (
                gt({
                  context: "bot list preview of the owner's own message",
                })`You: ${{ text: subjectText }}`
              ) : (
                subjectText
              )
            ) : (
              (botLine(bot, messages) ?? gt({ context: "bot sidebar row status" })`Idle`)
            )}
          </span>
          {showUnread ? (
            <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-sidebar-foreground/12 px-1 text-3xs leading-none font-medium text-sidebar-foreground tabular-nums transition-[scale,opacity] duration-300 ease-spring starting:scale-50 starting:opacity-0 motion-reduce:transition-none">
              {unread > 99 ? "99+" : unread}
            </span>
          ) : null}
        </span>
      </span>
    </button>
  );
}
