import { useNavigate } from "@tanstack/react-router";
import { T, plural, part as gtPart, useGT } from "gt-react";
import {
  ChevronRightIcon,
  CircleDashedIcon,
  Clock3Icon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";
import { useId, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";

import { useSidebar } from "../ui/sidebar";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { NavigationRailButton } from "./AgentInboxRailPrimitives";
import type { AgentInboxEntry, AgentInboxGroups, AgentInboxRowState } from "./AgentInbox.logic";

type GT = ReturnType<typeof useGT>;

const MATRIX_DOTS: ReadonlyArray<{
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly opacity: number;
}> = [
  { cx: 4, cy: 4, r: 1.5, opacity: 1 },
  { cx: 9, cy: 4, r: 1.24, opacity: 0.88 },
  { cx: 14, cy: 4, r: 0.98, opacity: 0.76 },
  { cx: 4, cy: 9, r: 1.24, opacity: 0.9 },
  { cx: 9, cy: 9, r: 1.1, opacity: 0.82 },
  { cx: 14, cy: 9, r: 0.92, opacity: 0.7 },
  { cx: 4, cy: 14, r: 0.98, opacity: 0.78 },
  { cx: 9, cy: 14, r: 0.9, opacity: 0.7 },
  { cx: 14, cy: 14, r: 0.78, opacity: 0.58 },
];

function AgentInboxIcon({ className }: { readonly className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" focusable="false" viewBox="0 0 18 18">
      {MATRIX_DOTS.map((dot) => (
        <circle
          key={`${dot.cx}:${dot.cy}`}
          cx={dot.cx}
          cy={dot.cy}
          fill="currentColor"
          fillOpacity={dot.opacity}
          r={dot.r}
        />
      ))}
    </svg>
  );
}

function stateLabel(gt: GT, state: AgentInboxRowState): string {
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

function stateTone(state: AgentInboxRowState): string {
  if (state === "approval") return "bg-warning/12 text-warning-foreground";
  if (state === "answer" || state === "request") return "bg-info/12 text-info-foreground";
  if (state === "queued") return "bg-muted text-muted-foreground";
  return "bg-stego-cobalt/12 text-stego-cobalt";
}

function StateIcon({ state }: { readonly state: AgentInboxRowState }) {
  const className = "size-3.5";
  if (state === "approval") return <ShieldQuestionIcon className={className} />;
  if (state === "answer" || state === "request") {
    return <MessageCircleQuestionIcon className={className} />;
  }
  if (state === "queued" || state === "waiting") return <Clock3Icon className={className} />;
  return <CircleDashedIcon className={className} />;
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

function useOpenAgentInboxEntry() {
  const navigate = useNavigate();
  return (entry: AgentInboxEntry) => {
    if (entry.kind === "thread") {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams({
          environmentId: entry.environmentId,
          threadId: entry.threadId,
        }),
      });
    } else {
      void navigate({
        to: "/bots",
        search: {
          environment: entry.environmentId,
          bot: entry.botId,
          task: entry.taskId,
          panel: "work",
        },
      });
    }
  };
}

function AgentInboxRow({
  entry,
  onOpen,
}: {
  readonly entry: AgentInboxEntry;
  readonly onOpen: (entry: AgentInboxEntry) => void;
}) {
  const gt = useGT();
  const title = entry.title || gt`Untitled thread`;
  const status = stateLabel(gt, entry.state);
  const metadata = [entry.context, entry.providerName, entry.environmentLabel]
    .filter((value): value is string => value !== null && value.length > 0)
    .join(" · ");
  const accessibleDetails = [status, entry.context, entry.providerName, entry.environmentLabel]
    .filter((value): value is string => value !== null && value.length > 0)
    .join(", ");
  const accessibleName = accessibleDetails ? gt`${title}, ${accessibleDetails}` : title;
  return (
    <li>
      <button
        aria-label={accessibleName}
        className="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-xl px-2 py-2 text-left outline-none transition-colors hover:bg-muted/80 focus-visible:bg-muted/80 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        data-agent-inbox-row=""
        onClick={() => onOpen(entry)}
        onKeyDown={rowKeyboardHandler}
        type="button"
      >
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-lg",
            stateTone(entry.state),
          )}
        >
          <StateIcon state={entry.state} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate font-medium text-xs">{title}</span>
            <span className="shrink-0 text-2xs text-muted-foreground">{status}</span>
          </span>
          {metadata ? (
            <span className="mt-0.5 block truncate text-2xs text-muted-foreground">{metadata}</span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function AgentInboxSection({
  entries,
  onOpen,
  title,
  disclosure,
}: {
  readonly entries: ReadonlyArray<AgentInboxEntry>;
  readonly onOpen: (entry: AgentInboxEntry) => void;
  readonly title: string;
  readonly disclosure?: {
    readonly controls: string;
    readonly expanded: boolean;
    readonly onToggle: () => void;
  };
}) {
  if (entries.length === 0) return null;
  const rows = (
    <ul className="flex flex-col gap-0.5" id={disclosure?.controls}>
      {entries.map((entry) => (
        <AgentInboxRow entry={entry} key={entry.id} onOpen={onOpen} />
      ))}
    </ul>
  );
  return (
    <section className="pt-2">
      {disclosure ? (
        <h2 className="px-2 pb-1">
          <button
            aria-controls={disclosure.controls}
            aria-expanded={disclosure.expanded}
            className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-1 text-left outline-none transition-colors hover:bg-muted/70 focus-visible:bg-muted/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            data-agent-inbox-active-toggle=""
            onClick={disclosure.onToggle}
            type="button"
          >
            <span className="min-w-0 flex-1 truncate font-medium text-2xs text-muted-foreground uppercase tracking-wide">
              {title}
            </span>
            <span className="text-2xs text-muted-foreground tabular-nums">{entries.length}</span>
            <ChevronRightIcon
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                disclosure.expanded && "rotate-90",
              )}
            />
          </button>
        </h2>
      ) : (
        <div className="flex items-center gap-2 px-2 pb-1">
          <h2 className="font-medium text-2xs text-muted-foreground uppercase tracking-wide">
            {title}
          </h2>
          <span className="text-2xs text-muted-foreground tabular-nums">{entries.length}</span>
        </div>
      )}
      {disclosure && !disclosure.expanded ? null : rows}
    </section>
  );
}

function AgentInboxEmpty() {
  return (
    <div className="flex flex-col items-center px-3 py-6 text-center">
      <div className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <AgentInboxIcon className="size-5" />
      </div>
      <p className="mt-3 font-medium text-xs">
        <T>Nothing needs you right now.</T>
      </p>
      <p className="mt-1 max-w-60 text-2xs text-muted-foreground leading-relaxed">
        <T>Approvals, questions, and active agent work will appear here.</T>
      </p>
    </div>
  );
}

export function AgentInboxDecisionCue({
  groups,
  className,
}: {
  readonly groups: AgentInboxGroups;
  readonly className?: string;
}) {
  const gt = useGT();
  const openEntry = useOpenAgentInboxEntry();
  const shortViewport = useMediaQuery("(max-height: 34rem)");
  const entry = groups.needsYou[0];
  if (entry === undefined || shortViewport) return null;

  const count = groups.needsYou.length;
  const countLabel = gt`${plural(
    { count },
    {
      one: gtPart`${{ count }} decision`,
      other: gtPart`${{ count }} decisions`,
    },
  )}`;
  const title = entry.title || gt`Untitled thread`;
  const action = stateLabel(gt, entry.state);
  const context = [entry.context, entry.environmentLabel]
    .filter((value): value is string => value !== null && value.length > 0)
    .join(" · ");
  const detail = context ? `${title} · ${context}` : title;
  const targetLabel = context ? gt`${title}, ${context}` : title;
  const accessibleLabel = gt`Open next decision: ${action}, ${targetLabel}. ${countLabel}`;

  return (
    <button
      aria-label={accessibleLabel}
      className={cn(
        "pointer-events-auto mx-auto mt-3 flex min-h-9 w-full max-w-md cursor-pointer items-center gap-2 rounded-full border border-border/70 px-2 py-1 text-left text-xs shadow-sm/5 outline-none transition-colors surface-glass hover:border-border focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
        className,
      )}
      data-agent-inbox-decision-cue=""
      onClick={() => openEntry(entry)}
      type="button"
    >
      <span
        className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-full",
          stateTone(entry.state),
        )}
      >
        <StateIcon state={entry.state} />
      </span>
      <span className="shrink-0 font-medium text-foreground tabular-nums">{countLabel}</span>
      <span
        className={cn(
          "shrink-0 rounded-full px-1.5 py-0.5 font-medium text-2xs",
          stateTone(entry.state),
        )}
      >
        {action}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{detail}</span>
      <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

export function AgentInboxButton({ groups }: { readonly groups: AgentInboxGroups }) {
  const gt = useGT();
  const openEntryInEnvironment = useOpenAgentInboxEntry();
  const { isMobile, setOpenMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const [activeExpanded, setActiveExpanded] = useState(false);
  const activeSectionId = useId();
  const attentionCount = groups.attentionCount;
  const attentionBadge = attentionCount > 99 ? "99+" : String(attentionCount);
  const accessibleLabel =
    attentionCount === 0
      ? gt`Agent inbox`
      : gt`Agent inbox, ${plural(
          { count: attentionCount },
          {
            one: gtPart`${{ count: attentionCount }} item needs attention`,
            other: gtPart`${{ count: attentionCount }} items need attention`,
          },
        )}`;

  const openEntry = (entry: AgentInboxEntry) => {
    setOpen(false);
    if (isMobile) setOpenMobile(false);
    openEntryInEnvironment(entry);
  };

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <SharedTooltipTrigger
        label={gt`Agent inbox`}
        render={
          <PopoverTrigger
            render={
              <NavigationRailButton aria-label={accessibleLabel} data-agent-inbox-trigger="" />
            }
          />
        }
        side="right"
      >
        <span className="relative flex size-[1.125rem] items-center justify-center text-primary">
          <AgentInboxIcon className="size-[1.125rem]" />
          {attentionCount > 0 ? (
            <span
              aria-hidden="true"
              className="absolute -top-2 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-guest px-1 font-semibold text-3xs text-white leading-none shadow-sm"
            >
              {attentionBadge}
            </span>
          ) : null}
        </span>
      </SharedTooltipTrigger>
      <PopoverPopup align="start" padding="compact" side="right" sideOffset={8} width="md">
        <div className="flex max-h-[min(32rem,calc(100dvh-6rem))] flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-1 pb-2">
            <PopoverTitle className="min-w-0 flex-1">
              <T>Agent inbox</T>
            </PopoverTitle>
            {attentionCount > 0 ? (
              <span className="rounded-full bg-guest/12 px-1.5 py-0.5 font-medium text-2xs text-guest-foreground tabular-nums">
                {attentionCount}
              </span>
            ) : null}
          </div>
          {groups.totalCount === 0 ? (
            <AgentInboxEmpty />
          ) : (
            <div
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-1"
              data-agent-inbox-list=""
            >
              <AgentInboxSection
                entries={groups.needsYou}
                onOpen={openEntry}
                title={gt`Needs you`}
              />
              <AgentInboxSection
                entries={groups.active}
                onOpen={openEntry}
                title={gt`Active and queued`}
                {...(groups.needsYou.length > 0
                  ? {
                      disclosure: {
                        controls: activeSectionId,
                        expanded: activeExpanded,
                        onToggle: () => setActiveExpanded((expanded) => !expanded),
                      },
                    }
                  : {})}
              />
            </div>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
