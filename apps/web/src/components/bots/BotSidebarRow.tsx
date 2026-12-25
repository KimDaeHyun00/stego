import type { Bot, BotId, BotTask } from "@stego-dev/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { HomeIcon, NetworkIcon, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import type { BotActivity } from "~/state/bots";
import { formatCompactRelativeTime } from "../../timestampFormat";
import { needsOwner } from "../swarm/liveSwarm.logic";
import { BotAvatar } from "./BotAvatar";
import { taskTitle } from "./BotConversation.logic";
import { botToneStyle } from "./BotMessage";
import { botLine } from "./botRecipes";
import { BotRoleTag, BotStatusMark, useBotRoleName, useBotStatusWord } from "./BotStatus";
import { classifyBotStatus, compactBotPreviewText, waitsForOwner } from "./BotStatus.logic";

const rowClassName =
  "relative flex w-full min-w-0 cursor-pointer items-center gap-2.5 overflow-hidden rounded-lg px-(--sidebar-row-content-inset) py-2 text-left outline-hidden transition-colors duration-150 not-data-active:hover:bg-sidebar-row-hover/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none";

/** A page about all of them, in the list so the highlight can travel to it like to any bot. */
function TeamPageRow({
  id,
  icon: Icon,
  label,
  active,
  onActivate,
  children,
}: {
  readonly id: string;
  readonly icon: LucideIcon;
  readonly label: string;
  readonly active: boolean;
  readonly onActivate: () => void;
  readonly children?: ReactNode;
}) {
  return (
    <button
      type="button"
      data-sidebar-row={id}
      data-active={active || undefined}
      data-highlight-key={id}
      aria-current={active ? "page" : undefined}
      onClick={onActivate}
      className={cn(rowClassName, "min-h-8 py-1 pointer-coarse:min-h-11")}
    >
      <Icon aria-hidden className="size-4 shrink-0 text-(--sidebar-icon-color)" />
      <span className="min-w-0 flex-1 truncate text-sm leading-5 text-sidebar-foreground">
        {label}
      </span>
      {children}
    </button>
  );
}

export function BotChartRow(props: { readonly active: boolean; readonly onActivate: () => void }) {
  const gt = useGT();
  return (
    <TeamPageRow
      id="chart"
      icon={NetworkIcon}
      label={gt({ context: "who leads whom among the bots" })`Org chart`}
      {...props}
    />
  );
}

/** The team's room. */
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
    <TeamPageRow
      id="home"
      icon={HomeIcon}
      label={gt({ context: "bot sidebar home row" })`Home`}
      active={active}
      onActivate={onActivate}
    >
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
    </TeamPageRow>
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
  navigationParent,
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
  /** The sidebar tree row it stands under. */
  readonly navigationParent?: string | undefined;
  readonly onActivate: (botId: BotId) => void;
  readonly onContextMenu?: ((bot: Bot, event: React.MouseEvent) => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const roleName = useBotRoleName()(bot.role);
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
      : attention && activity?.hire != null
        ? gt`Wants to add ${{ bot: activity.hire.hire.name }}`
        : swarm !== null && (working || (attention && needsOwner(swarm.phase)))
          ? swarm.title
          : null;
  const fromOwner =
    subject !== null &&
    subject.kind !== "review" &&
    subject.delegatedByTaskId === undefined &&
    subject.reportForTaskId === undefined;
  const statusWord = useBotStatusWord();
  const statusText = status !== "idle" ? statusWord(status) : failed ? statusWord("failed") : null;
  const at = latest?.completedAt ?? latest?.startedAt ?? latest?.createdAt ?? null;
  const label = [
    archived ? gt`${{ bot: bot.name }} (archived)` : bot.name,
    ...(roleName === null ? [] : [roleName]),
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
      data-sidebar-row={bot.id}
      data-sidebar-parent={navigationParent}
      data-active={isRouteActive || undefined}
      data-highlight-key={bot.id}
      aria-label={label}
      aria-current={isRouteActive ? "page" : undefined}
      onClick={() => onActivate(bot.id)}
      onContextMenu={onContextMenu === undefined ? undefined : (event) => onContextMenu(bot, event)}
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
          <BotRoleTag role={bot.role} name={bot.name} />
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
              (botLine(bot, messages) ?? statusWord("idle"))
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
