import type { Bot } from "@stego-dev/contracts";
import { useGT, useMessages } from "gt-react";
import type { LucideIcon } from "lucide-react";
import { useState, type ComponentProps, type CSSProperties, type ReactNode } from "react";

import { openMessageMenu } from "~/contextMenuActions";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import type { BotActivity } from "~/state/bots";
import {
  formatChatTimestampTooltip,
  formatDayHeading,
  formatShortTimestamp,
} from "../../timestampFormat";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { BotAvatar } from "./BotAvatar";
import { botCharacter } from "./botCharacters";
import { withModelNames } from "./BotConversation.logic";

/**
 * Arrivals move only once the list around them has been painted: its scroller takes
 * `enableMotionAfterPaint`, so opening a chat is still and only what joins it later animates.
 */
export const arriveClassName =
  "motion-safe:in-data-[motion=on]:transition-[opacity,translate,scale] motion-safe:in-data-[motion=on]:duration-450 motion-safe:in-data-[motion=on]:ease-spring starting:opacity-0";

/** Ref for the scroller around such rows: what is there at first is still, what follows moves. */
export function enableMotionAfterPaint(node: HTMLElement | null) {
  if (node === null) return undefined;
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      node.dataset.motion = "on";
    });
  });
  return () => cancelAnimationFrame(frame);
}

export function botToneStyle(hue: number): CSSProperties {
  return { "--bot-hue": botCharacter(hue).hue } as CSSProperties;
}

/** The day above what was said on it. Solid, because it stays in sight over what scrolls by. */
export function DayHeading({ at }: { readonly at: string }) {
  const messages = useMessages();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  return (
    <div className="day-heading pointer-events-none sticky top-2 z-10 flex justify-center">
      <time
        dateTime={at}
        className="rounded-full border border-border/60 bg-card px-2.5 py-0.5 text-2xs font-medium text-muted-foreground shadow-xs"
      >
        {formatDayHeading(at, nowMs, messages)}
      </time>
    </div>
  );
}

export function MessageTime({
  at,
  className,
}: {
  readonly at: string;
  readonly className?: string;
}) {
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return (
    <SharedTooltipTrigger
      render={
        <time
          dateTime={at}
          className={cn("shrink-0 text-2xs text-muted-foreground tabular-nums", className)}
        />
      }
      label={formatChatTimestampTooltip(at, timestampFormat, messages)}
    >
      {formatShortTimestamp(at, timestampFormat)}
    </SharedTooltipTrigger>
  );
}

/** The bot's side: its character in the gutter, everything it says in one column beside it. */
export function BotTurnFrame({
  bot,
  activity,
  live,
  at,
  children,
}: {
  readonly bot: Bot;
  /** Only the newest turn wears the bot's current mood; older ones keep a resting face. */
  readonly activity?: BotActivity | undefined;
  readonly live: boolean;
  readonly at: string | null;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="bot-tone group/message grid grid-cols-[auto_minmax(0,1fr)] gap-x-2.5"
      style={botToneStyle(bot.avatarHue)}
      onContextMenu={(event) => openMessageMenu(event)}
    >
      <span className={cn("origin-bottom starting:scale-50", arriveClassName)}>
        <BotAvatar
          hue={bot.avatarHue}
          activity={activity}
          still={activity === undefined && !live}
          className="size-7"
        />
      </span>
      <div className="flex min-w-0 flex-col items-start gap-1.5 pt-1">
        <div className="flex h-5 max-w-full items-center gap-2">
          <span className="truncate text-xs font-medium text-foreground">{bot.name}</span>
          {at === null ? null : <MessageTime at={at} />}
        </div>
        {children}
      </div>
    </div>
  );
}

/**
 * Message actions stay out of the way until the message has the pointer, focus or a finger. The
 * newest message keeps its own in view, since that is the one a reader acts on.
 */
export function MessageActions({
  pinned = false,
  className,
  ...props
}: ComponentProps<"div"> & { readonly pinned?: boolean }) {
  return (
    <div
      data-message-actions=""
      className={cn(
        "flex shrink-0 items-center gap-0.5 transition-opacity duration-150 motion-reduce:transition-none",
        !pinned &&
          "opacity-0 group-focus-within/message:opacity-100 group-hover/message:opacity-100 has-data-panel-open:opacity-100 pointer-coarse:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

export function MessageAction({
  icon: Icon,
  label,
  disabled = false,
  onClick,
}: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly disabled?: boolean;
  readonly onClick: (opener: HTMLButtonElement) => void;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          data-message-actions=""
          aria-label={label}
          disabled={disabled}
          onClick={(event) => onClick(event.currentTarget)}
        />
      }
      label={label}
    >
      <Icon aria-hidden />
    </SharedTooltipTrigger>
  );
}

const LONG_TEXT_LENGTH = 900;
const LONG_TEXT_LINES = 14;

/** A pasted log or a long brief folds, so one message never pushes the reply out of view. */
export function FoldingText({ text }: { readonly text: string }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const long =
    text.length > LONG_TEXT_LENGTH ||
    text.split("\n", LONG_TEXT_LINES + 1).length > LONG_TEXT_LINES;
  return (
    <>
      <span
        dir="auto"
        className={cn(
          "block whitespace-pre-wrap wrap-anywhere",
          long && !expanded && "line-clamp-10",
        )}
      >
        {withModelNames(text)}
      </span>
      {long ? (
        <span className="mt-1 block text-xs">
          <InlineButton
            tone="muted"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? gt`Show less` : gt`Show more`}
          </InlineButton>
        </span>
      ) : null}
    </>
  );
}
