import { useNavigate } from "@tanstack/react-router";
import { T, plural, part as gtPart, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "~/threadRoutes";

import { BotAvatar } from "../bots/BotAvatar";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebar } from "../ui/sidebar";
import type { AgentInboxEntry, AgentInboxGroups, AgentInboxTeammate } from "./AgentInbox.logic";
import { AgentInboxMatrix } from "./AgentInboxMatrix";
import { NavigationRailButton } from "./AgentInboxRailPrimitives";
import { RailIcon } from "./RailIcon";
import {
  AgentInboxRows,
  AgentInboxStateMark,
  inboxBadgeClassName,
  inboxStateLabel,
  inboxTitle,
  inboxTone,
  inboxWordClassName,
} from "./AgentInboxRows";

const RESTING_TEAM_SHOWN = 5;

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
      // The conversation, because that is where the bot's question or plan can be answered.
      void navigate({
        to: "/bots",
        search: {
          environment: entry.environmentId,
          bot: entry.botId,
          ...(entry.taskId === null ? {} : { task: entry.taskId }),
        },
      });
    }
  };
}

function AgentInboxHeading({
  count,
  children,
}: {
  readonly count: number;
  readonly children: ReactNode;
}) {
  return (
    <>
      <span className="min-w-0 truncate">{children}</span>
      <span className="font-normal tabular-nums">{count}</span>
    </>
  );
}

const headingClassName =
  "flex min-h-7 min-w-0 items-center gap-1.5 px-2 text-xs font-medium text-muted-foreground";

/** Nobody is asking for anything, so the team rests: their faces if there are bots. */
function AgentInboxEmpty({ team }: { readonly team: ReadonlyArray<AgentInboxTeammate> }) {
  return (
    <div className="flex flex-col items-center px-3 pt-7 pb-6 text-center">
      {team.length === 0 ? (
        <AgentInboxMatrix live className="size-7 text-muted-foreground" />
      ) : (
        <span className="flex items-end justify-center gap-1">
          {team.slice(0, RESTING_TEAM_SHOWN).map((bot, index) => (
            <span
              key={bot.id}
              style={{ transitionDelay: `${index * 50}ms` }}
              className="flex transition-[opacity,translate] duration-500 ease-spring starting:translate-y-3 starting:opacity-0 motion-reduce:transition-none"
            >
              <BotAvatar hue={bot.avatarHue} face="sleeping" className="size-11" />
            </span>
          ))}
        </span>
      )}
      <p className="mt-4 text-sm font-medium">
        <T>Nothing needs you right now.</T>
      </p>
      <p className="mt-1 max-w-64 text-xs leading-5 text-pretty text-muted-foreground">
        <T>Approvals, questions, and active agent work will appear here.</T>
      </p>
    </div>
  );
}

/** The next decision, on the pages where nothing else would show that one is waiting. */
export function AgentInboxDecisionCue({
  groups,
  className,
}: {
  readonly groups: AgentInboxGroups;
  readonly className?: string;
}) {
  const gt = useGT();
  const messages = useMessages();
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
  const tone = inboxTone(entry.state);
  const title = inboxTitle(gt, entry, messages);
  const action = inboxStateLabel(gt, entry.state);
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
        "group/cue pointer-events-auto mx-auto mt-3 flex min-h-8 w-fit max-w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left text-xs outline-hidden transition-[opacity,translate,background-color] duration-500 ease-spring starting:translate-y-2 starting:opacity-0 hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
        className,
      )}
      data-agent-inbox-decision-cue=""
      onClick={() => openEntry(entry)}
      type="button"
    >
      <span key={entry.id} className="flex min-w-0 items-center gap-2 motion-safe:animate-label-in">
        <AgentInboxStateMark state={entry.state} />
        <span className={cn("shrink-0", inboxWordClassName[tone])}>{action}</span>
        <span className="min-w-0 truncate text-secondary-label">{detail}</span>
      </span>
      {count === 1 ? null : (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {gt({
            context: "after the first waiting decision",
          })`and ${{ count: count - 1 }} more`}
        </span>
      )}
      <ChevronRightIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover/cue:translate-x-0.5 motion-reduce:transition-none"
      />
    </button>
  );
}

export function AgentInboxButton({ groups }: { readonly groups: AgentInboxGroups }) {
  const gt = useGT();
  const openEntryInEnvironment = useOpenAgentInboxEntry();
  const { isMobile, setOpenMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const [activeExpanded, setActiveExpanded] = useState(false);
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const attentionCount = groups.attentionCount;
  const attentionBadge = attentionCount > 99 ? "99+" : String(attentionCount);
  const mostUrgent = groups.needsYou[0];
  const live = groups.active.some((entry) => inboxTone(entry.state) === "working");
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

  const activeHeading = (
    <AgentInboxHeading count={groups.active.length}>{gt`Active and queued`}</AgentInboxHeading>
  );
  const activeRows = <AgentInboxRows entries={groups.active} nowMs={nowMs} onOpen={openEntry} />;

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
        <span className="relative flex">
          <RailIcon name="inbox" live={live} notched={mostUrgent !== undefined} />
          {mostUrgent === undefined ? null : (
            <span
              key={attentionBadge}
              aria-hidden="true"
              data-agent-inbox-badge={mostUrgent.state}
              className={cn(
                "absolute -top-1.75 left-3.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full px-1 text-3xs leading-none font-semibold tabular-nums transition-[scale,background-color] duration-450 ease-spring-pop starting:scale-0 motion-reduce:transition-none",
                inboxBadgeClassName[inboxTone(mostUrgent.state)],
              )}
            >
              {attentionBadge}
            </span>
          )}
        </span>
      </SharedTooltipTrigger>
      <PopoverPopup align="start" padding="compact" side="right" sideOffset={8} width="lg">
        <PopoverTitle className="mx-2 mt-1 mb-1.5">
          <T>Agent inbox</T>
        </PopoverTitle>
        {groups.totalCount === 0 ? (
          <AgentInboxEmpty team={groups.team} />
        ) : (
          <ScrollArea
            scrollFade
            focusRing={false}
            radius="none"
            className="-me-3 h-auto max-h-[min(30rem,calc(100dvh-8rem))] w-auto"
          >
            <div className="flex flex-col gap-2 pe-3 pb-1" data-agent-inbox-list="">
              {groups.needsYou.length === 0 ? null : (
                <section>
                  <h2 className={headingClassName}>
                    <AgentInboxHeading count={groups.needsYou.length}>
                      {gt`Needs you`}
                    </AgentInboxHeading>
                  </h2>
                  <AgentInboxRows entries={groups.needsYou} nowMs={nowMs} onOpen={openEntry} />
                </section>
              )}
              {groups.active.length === 0 ? null : groups.needsYou.length === 0 ? (
                <section>
                  <h2 className={headingClassName}>{activeHeading}</h2>
                  {activeRows}
                </section>
              ) : (
                // What runs by itself folds away while something else needs the reader.
                <Collapsible
                  render={<section />}
                  open={activeExpanded}
                  onOpenChange={setActiveExpanded}
                >
                  <h2>
                    <CollapsibleTrigger
                      data-agent-inbox-active-toggle=""
                      className={cn(
                        headingClassName,
                        "group/toggle w-full rounded-md outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                      )}
                    >
                      {activeHeading}
                      <ChevronRightIcon
                        aria-hidden="true"
                        className="ml-auto size-3.5 shrink-0 transition-transform duration-250 ease-drawer group-data-panel-open/toggle:rotate-90 motion-reduce:transition-none"
                      />
                    </CollapsibleTrigger>
                  </h2>
                  <CollapsiblePanel>{activeRows}</CollapsiblePanel>
                </Collapsible>
              )}
            </div>
          </ScrollArea>
        )}
      </PopoverPopup>
    </Popover>
  );
}
