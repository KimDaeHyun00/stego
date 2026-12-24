import type { Bot } from "@stego-dev/contracts";
import { part, plural, useGT } from "gt-react";
import type { MouseEvent } from "react";

import { useGridMotion } from "~/hooks/useGridMotion";
import { useMeasuredWidth } from "~/hooks/useMeasuredWidth";
import { cn } from "~/lib/utils";
import type { BotActivity } from "~/state/bots";
import { BotAvatar } from "../bots/BotAvatar";
import { settledReplyText } from "../bots/BotConversation.logic";
import { botToneStyle } from "../bots/BotMessage";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const FACE_WIDTH_PX = 46;

export interface SidebarTeammate {
  readonly bot: Bot;
  readonly activity: BotActivity;
  readonly unread: number;
}

const tileClassName =
  "group/face flex w-full min-w-0 cursor-pointer flex-col items-center gap-0.5 rounded-lg py-1 outline-hidden transition-colors duration-150 hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none";
const faceClassName =
  "relative flex origin-bottom transition-[scale] duration-300 ease-spring-pop group-active/face:scale-95 motion-safe:group-hover/face:scale-112 motion-reduce:transition-none";
const nameClassName =
  "flex w-full min-w-0 items-center justify-center gap-0.5 text-2xs leading-4 text-sidebar-muted-foreground transition-colors duration-150 group-hover/face:text-sidebar-foreground motion-reduce:transition-none";

function TeammateFace({
  teammate: { bot, activity, unread },
  onOpen,
  onContextMenu,
}: {
  readonly teammate: SidebarTeammate;
  readonly onOpen: (teammate: SidebarTeammate) => void;
  readonly onContextMenu: (bot: Bot, event: MouseEvent) => void;
}) {
  const gt = useGT();
  const latest = activity.latest;
  const said = latest === null ? null : compactBotPreviewText(settledReplyText(latest));
  const label =
    unread > 0
      ? `${bot.name}, ${gt`${plural(
          { count: unread },
          {
            one: part`${{ count: unread }} new reply`,
            other: part`${{ count: unread }} new replies`,
          },
        )}`}`
      : bot.name;
  return (
    <SharedTooltipTrigger
      side="bottom"
      label={
        <span className="flex max-w-56 flex-col gap-0.5">
          <span className="font-medium">{bot.name}</span>
          {said === null ? null : (
            <span className="line-clamp-2 text-muted-foreground">{said}</span>
          )}
        </span>
      }
      render={
        <button
          type="button"
          aria-label={label}
          data-sidebar-bot-face={bot.id}
          onClick={() => onOpen({ bot, activity, unread })}
          onContextMenu={(event) => onContextMenu(bot, event)}
          className={tileClassName}
        />
      }
    >
      <span className={faceClassName}>
        <BotAvatar hue={bot.avatarHue} activity={activity} className="size-8" />
        {unread > 0 ? (
          <span className="absolute -top-0.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-message-action px-1 text-3xs leading-none font-semibold text-message-action-foreground tabular-nums ring-2 ring-sidebar transition-[scale,opacity] duration-400 ease-spring-pop starting:scale-0 starting:opacity-0 motion-reduce:transition-none">
            {unread > 99 ? "99+" : unread}
          </span>
        ) : null}
      </span>
      <span className={cn(nameClassName, unread > 0 && "font-medium text-sidebar-foreground")}>
        <span className="truncate">{bot.name}</span>
      </span>
    </SharedTooltipTrigger>
  );
}

/** Everyone without work, side by side, so a whole team takes the height of one row. */
export function SidebarBotFaces({
  teammates,
  teamSize,
  onOpen,
  onContextMenu,
  onOpenAll,
}: {
  readonly teammates: ReadonlyArray<SidebarTeammate>;
  readonly teamSize: number;
  readonly onOpen: (teammate: SidebarTeammate) => void;
  readonly onContextMenu: (bot: Bot, event: MouseEvent) => void;
  readonly onOpenAll: () => void;
}) {
  const gt = useGT();
  const [frameRef, width] = useMeasuredWidth();
  const places = Math.max(2, Math.floor((width ?? 0) / FACE_WIDTH_PX));
  const shown =
    width === null ? [] : teammates.length > places ? teammates.slice(0, places - 1) : teammates;
  const hiddenCount = width === null ? 0 : teammates.length - shown.length;
  const attachMotion = useGridMotion(shown.map(({ bot }) => bot.id).join("\n"));
  return (
    <div ref={frameRef}>
      <ul
        ref={attachMotion}
        aria-label={gt({
          context: "bot sidebar section, every bot that is not waiting",
        })`Team`}
        className="relative grid gap-x-0.5"
        style={{ gridTemplateColumns: `repeat(${places}, minmax(0, 1fr))` }}
      >
        {shown.map((teammate, index) => (
          <li
            key={teammate.bot.id}
            style={{
              ...botToneStyle(teammate.bot.avatarHue),
              transitionDelay: `${index * 35}ms`,
            }}
            className="bot-tone flex min-w-0 list-none transition-[opacity,translate] duration-450 ease-spring starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none"
          >
            <TeammateFace teammate={teammate} onOpen={onOpen} onContextMenu={onContextMenu} />
          </li>
        ))}
        {hiddenCount > 0 ? (
          <li key="rest" className="flex min-w-0 list-none">
            <button
              type="button"
              aria-label={gt`View all ${{ count: teamSize }} bots`}
              data-testid="sidebar-bots-view-all"
              onClick={onOpenAll}
              className={tileClassName}
            >
              <span
                className={cn(
                  faceClassName,
                  "size-8 items-center justify-center rounded-full bg-sidebar-foreground/7 text-xs font-medium text-sidebar-foreground/80 tabular-nums",
                )}
              >
                +{hiddenCount}
              </span>
              <span className={nameClassName}>
                <span className="truncate">{gt({ context: "sidebar bots filter" })`All`}</span>
              </span>
            </button>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
