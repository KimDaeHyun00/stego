import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { useGT, useMessages } from "gt-react";
import { MessageSquareTextIcon } from "lucide-react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEventHandler } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { useListMotion } from "~/hooks/useListMotion";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { cn } from "~/lib/utils";
import type { MessageResolver } from "~/i18n/messages";
import { formatCompactRelativeTime } from "../../timestampFormat";
import { BotAvatar } from "../bots/BotAvatar";
import { learnHeading } from "../bots/botKnowledge.logic";
import { botToneStyle } from "../bots/BotMessage";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { useBotTaskMenu } from "../bots/useBotTaskMenu";
import { canShareWithGuestAtom } from "../chat/guestShareAvailability";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import type { AgentInboxEntry, AgentInboxRowState } from "./AgentInbox.logic";

type GT = ReturnType<typeof useGT>;

/** What a state asks of its reader. Amber wants a decision, blue an answer, fuchsia is a guest. */
type AgentInboxTone = "approval" | "answer" | "request" | "working" | "resting";

export function inboxTone(state: AgentInboxRowState): AgentInboxTone {
  switch (state) {
    case "approval":
    case "answer":
    case "request":
      return state;
    case "waiting":
    case "queued":
      return "resting";
    case "preparing":
    case "working":
    case "planning":
    case "reviewing":
      return "working";
  }
}

export const inboxWordClassName: Record<AgentInboxTone, string> = {
  approval: "text-warning-foreground",
  answer: "text-info-foreground",
  request: "text-guest-foreground",
  working: "text-muted-foreground",
  resting: "text-muted-foreground",
};

export const inboxBadgeClassName: Record<AgentInboxTone, string> = {
  approval: "bg-warning text-black",
  answer: "bg-info text-white",
  request: "bg-guest text-white",
  working: "bg-message-action text-message-action-foreground",
  resting: "bg-muted text-muted-foreground",
};

const marks: Record<AgentInboxRowState, DotMatrixMark> = {
  approval: "approve",
  answer: "answer",
  request: "answer",
  preparing: "connecting",
  working: "working",
  waiting: "queued",
  planning: "writing",
  reviewing: "scanning",
  queued: "queued",
};

export function inboxStateLabel(gt: GT, state: AgentInboxRowState): string {
  switch (state) {
    case "approval":
      return gt`Needs approval`;
    case "answer":
      return gt`Answer needed`;
    case "request":
      return gt`Guest request`;
    case "preparing":
      return gt`Preparing`;
    case "working":
      return gt`Working`;
    case "waiting":
      return gt`Waiting`;
    case "planning":
      return gt`Planning`;
    case "reviewing":
      return gt`In review`;
    case "queued":
      return gt`Queued`;
  }
}

export function inboxTitle(gt: GT, entry: AgentInboxEntry, messages: MessageResolver): string {
  if (entry.kind === "bot-task" && entry.hires) return gt`Wants to add ${{ bot: entry.title }}`;
  if (entry.kind === "bot-task" && entry.learn) {
    return learnHeading(entry.title, entry.learn, messages);
  }
  return entry.title || gt`Untitled thread`;
}

export function AgentInboxStateMark({
  state,
  className,
}: {
  readonly state: AgentInboxRowState;
  readonly className?: string;
}) {
  return (
    <DotMatrix
      mark={marks[state]}
      className={cn(state === "request" && "text-guest-foreground", className)}
    />
  );
}

/** Who a row is about: a bot's own face, or the agent that runs a thread. */
function AgentInboxWho({ entry }: { readonly entry: AgentInboxEntry }) {
  if (entry.kind === "bot-task") {
    return <BotAvatar hue={entry.avatarHue} still className="size-4" />;
  }
  return entry.provider === null ? (
    <MessageSquareTextIcon aria-hidden className="size-3.5 shrink-0" />
  ) : (
    <ProviderInstanceIcon
      driverKind={entry.provider.driverKind}
      displayName={entry.provider.displayName}
      accentColor={entry.provider.accentColor}
      acpRegistryAgentId={entry.provider.acpRegistryAgentId}
      acpRegistryIconUrl={entry.provider.acpRegistryIconUrl}
      className="text-foreground/80"
      iconClassName="size-3.5"
    />
  );
}

function moveRowFocus(current: HTMLButtonElement, key: string) {
  const root = current.closest<HTMLElement>("[data-agent-inbox-list]");
  const rows = Array.from(
    root?.querySelectorAll<HTMLButtonElement>("[data-agent-inbox-row]") ?? [],
  );
  if (rows.length === 0) return;
  const currentIndex = rows.indexOf(current);
  const nextIndex =
    key === "Home"
      ? 0
      : key === "End"
        ? rows.length - 1
        : key === "ArrowUp"
          ? (currentIndex - 1 + rows.length) % rows.length
          : (currentIndex + 1) % rows.length;
  rows[nextIndex]?.focus();
}

function rowKeyboardHandler(event: ReactKeyboardEvent<HTMLButtonElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  moveRowFocus(event.currentTarget, event.key);
}

interface RowProps<Entry extends AgentInboxEntry = AgentInboxEntry> {
  readonly entry: Entry;
  readonly nowMs: number;
  readonly onOpen: (entry: AgentInboxEntry) => void;
}

function AgentInboxRow({
  entry,
  nowMs,
  onOpen,
  onContextMenu,
}: RowProps & { readonly onContextMenu: MouseEventHandler }) {
  const gt = useGT();
  const messages = useMessages();
  const title = inboxTitle(gt, entry, messages);
  const status = inboxStateLabel(gt, entry.state);
  const tone = inboxTone(entry.state);
  const details = [entry.context, entry.providerName, entry.environmentLabel].filter(
    (value): value is string => value !== null && value.length > 0,
  );
  const metadata = details.join(" · ");
  const ask = entry.kind === "bot-task" ? compactBotPreviewText(entry.ask) : null;
  const accessibleDetails = [status, ...details, ...(ask === null ? [] : [ask])].join(", ");
  return (
    <button
      aria-label={gt`${title}, ${accessibleDetails}`}
      className={cn(
        "flex min-h-13 w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 text-left outline-hidden transition-colors duration-150 hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
        entry.kind === "bot-task" && "bot-tone",
      )}
      data-agent-inbox-row=""
      onClick={() => onOpen(entry)}
      onContextMenu={onContextMenu}
      onKeyDown={rowKeyboardHandler}
      style={entry.kind === "bot-task" ? botToneStyle(entry.avatarHue) : undefined}
      type="button"
    >
      <AgentInboxStateMark state={entry.state} className="mt-0.5" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm leading-5 text-foreground">{title}</span>
          <time
            dateTime={entry.activityAt}
            className="shrink-0 text-2xs text-muted-foreground tabular-nums"
          >
            {formatCompactRelativeTime(entry.activityAt, nowMs, messages)}
          </time>
        </span>
        <span className="flex h-4.5 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <AgentInboxWho entry={entry} />
          {metadata ? <span className="min-w-0 truncate">{metadata}</span> : null}
          {metadata ? <span aria-hidden>·</span> : null}
          <span
            key={entry.state}
            className={cn("shrink-0 motion-safe:animate-label-in", inboxWordClassName[tone])}
          >
            {status}
          </span>
        </span>
        {ask === null ? null : (
          <span className="mt-0.5 line-clamp-2 text-xs leading-5 text-pretty wrap-anywhere text-secondary-label">
            {ask}
          </span>
        )}
      </span>
    </button>
  );
}

/** A thread's row offers what the thread offers in the sidebar. */
function ThreadInboxRow(props: RowProps<Extract<AgentInboxEntry, { readonly kind: "thread" }>>) {
  const { environmentId, projectCwd, threadId } = props.entry;
  const { openMenu } = useThreadActionMenu({
    threadRef: scopeThreadRef(environmentId, threadId),
    projectCwd,
    canShareWithGuest: useAtomValue(canShareWithGuestAtom(environmentId)),
  });
  return (
    <AgentInboxRow
      {...props}
      onContextMenu={(event) => {
        event.preventDefault();
        openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
      }}
    />
  );
}

/** A bot's row offers what its task offers in the task list. */
function BotInboxRow(props: RowProps<Extract<AgentInboxEntry, { readonly kind: "bot-task" }>>) {
  const { environmentId, task } = props.entry;
  const { openMenu } = useBotTaskMenu(environmentId);
  return <AgentInboxRow {...props} onContextMenu={(event) => task && openMenu(task, event)} />;
}

/** Rows follow each other in as the inbox opens, then glide when one is settled elsewhere. */
export function AgentInboxRows({
  entries,
  nowMs,
  onOpen,
}: {
  readonly entries: ReadonlyArray<AgentInboxEntry>;
  readonly nowMs: number;
  readonly onOpen: (entry: AgentInboxEntry) => void;
}) {
  const attachListMotion = useListMotion(entries.map((entry) => entry.id).join("\n"));
  return (
    <ul ref={attachListMotion} className="relative flex min-w-0 flex-col gap-0.5">
      {entries.map((entry, index) => (
        <li
          key={entry.id}
          style={{ transitionDelay: `${Math.min(index, 6) * 40}ms` }}
          className="list-none transition-[opacity,translate] duration-400 ease-spring starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none"
        >
          {entry.kind === "thread" ? (
            <ThreadInboxRow entry={entry} nowMs={nowMs} onOpen={onOpen} />
          ) : (
            <BotInboxRow entry={entry} nowMs={nowMs} onOpen={onOpen} />
          )}
        </li>
      ))}
    </ul>
  );
}
