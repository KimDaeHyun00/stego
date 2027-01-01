import type { BotId, BotTask } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useListMotion } from "~/hooks/useListMotion";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { countUnreadReplies, useSeenBotReplies } from "~/state/botReplies";
import { botActivity, botRuntimeWaits, botWaitTarget, useBotsEnvironmentId } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useBotSwarmSignals } from "~/state/liveSwarms";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { BotAvatar } from "../bots/BotAvatar";
import { BotSidebarRow } from "../bots/BotSidebarRow";
import { classifyBotStatus, waitsForOwner } from "../bots/BotStatus.logic";
import { inTreeOrder } from "../bots/botTree";
import { CreateBotDialog } from "../bots/CreateBotDialog";
import { useBotMenu } from "../bots/useBotMenu";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { SidebarBotFaces, type SidebarTeammate } from "./SidebarBotFaces";

export const SIDEBAR_BOTS_EXPANDED_KEY = "t3code:sidebar:bots-expanded";
const BUSY_ROW_LIMIT = 5;

const statusRank = { approval: 0, answer: 1, stuck: 2, idle: 3, working: 4, paused: 5 } as const;

const countClassName =
  "inline-flex h-4 shrink-0 items-center gap-1 text-xs leading-none tabular-nums transition-opacity duration-300 starting:opacity-0 motion-reduce:transition-none";

/**
 * The bots, above the threads of the code sidebar. A bot takes a row while it waits, works or has
 * said something new; the others stand together in one line, so the threads keep their room.
 */
export function SidebarBotsSection() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const environmentId = useBotsEnvironmentId();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const [expanded, setExpanded] = useLocalStorage(SIDEBAR_BOTS_EXPANDED_KEY, true, Schema.Boolean);
  const [seenReplies] = useSeenBotReplies(environmentId);
  const [creating, setCreating] = useState(false);
  const rosterQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.botsLive({ environmentId, input: {} }),
  );
  const threadShells = useQuietThreadShells();
  const openBotMenu = useBotMenu(environmentId);

  const bots = rosterQuery.data?.bots ?? [];
  const tasks = rosterQuery.data?.tasks ?? [];
  const tasksByBotId = new Map<BotId, BotTask[]>();
  for (const task of tasks) {
    const list = tasksByBotId.get(task.botId);
    if (list) list.push(task);
    else tasksByBotId.set(task.botId, [task]);
  }
  const waits = botRuntimeWaits(threadShells, environmentId);
  const swarms = useBotSwarmSignals(environmentId);
  const suggestions = rosterQuery.data?.suggestions;
  const team = inTreeOrder(bots.filter((bot) => bot.archivedAt === null)).map((bot) => {
    const own = tasksByBotId.get(bot.id) ?? [];
    const activity = botActivity(own, waits, bot.id, swarms.get(bot.id), suggestions);
    const unread = countUnreadReplies(own, seenReplies, bot.id);
    return { bot, activity, unread, status: classifyBotStatus(activity) };
  });
  const busy = team.filter(({ status }) => status !== "idle");
  const workingCount = busy.filter(({ status }) => status === "working").length;
  const waitingCount = busy.filter(({ status }) => waitsForOwner(status)).length;
  const rows = team
    .filter(({ status, unread }) => status !== "idle" || unread > 0)
    .toSorted((a, b) => statusRank[a.status] - statusRank[b.status])
    .slice(0, BUSY_ROW_LIMIT);
  // A reply nobody has read yet must not hide behind the last face.
  const resting = team
    .filter((teammate) => teammate.status === "idle" && !rows.includes(teammate))
    .toSorted((a, b) => (a.unread > 0 ? 0 : 1) - (b.unread > 0 ? 0 : 1));
  const attachRowMotion = useListMotion(rows.map(({ bot }) => bot.id).join("\n"));

  if (environmentId === null || rosterQuery.data === null) {
    return null;
  }

  const openBots = (search: { readonly bot?: BotId } & ReturnType<typeof botWaitTarget>) => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to: "/bots", search: { environment: environmentId, ...search } });
  };
  const openTeammate = ({ bot, activity }: SidebarTeammate) =>
    openBots({ bot: bot.id, ...botWaitTarget(activity) });

  return (
    <>
      <section
        aria-label={gt({ context: "sidebar mode" })`Bots`}
        data-sidebar-bots-section=""
        className={expanded ? "mb-2" : undefined}
      >
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <CollapsibleSectionHeader
              expanded={expanded}
              data-testid="sidebar-bots-toggle"
              onClick={() => setExpanded((value) => !value)}
              accessory={
                expanded || busy.length === 0 ? null : (
                  <span className="flex shrink-0 items-center gap-2">
                    {waitingCount > 0 ? (
                      <span
                        data-testid="sidebar-bots-urgent-badge"
                        className={cn(countClassName, "text-warning-foreground")}
                      >
                        <DotMatrix mark="approve" />
                        {waitingCount}
                      </span>
                    ) : null}
                    {workingCount > 0 ? (
                      <span
                        data-testid="sidebar-bots-working-badge"
                        className={cn(countClassName, "text-sidebar-muted-foreground")}
                      >
                        <DotMatrix mark="working" className="text-primary" />
                        {workingCount}
                      </span>
                    ) : null}
                  </span>
                )
              }
            >
              {gt({ context: "sidebar mode" })`Bots`}
            </CollapsibleSectionHeader>
          </div>
          <SharedTooltipTrigger
            label={gt`Create a bot`}
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Create a bot`}
                data-testid="sidebar-bots-create"
                onClick={() => setCreating(true)}
              />
            }
          >
            <PlusIcon />
          </SharedTooltipTrigger>
        </div>

        {!expanded ? null : team.length === 0 ? (
          <button
            type="button"
            data-testid="sidebar-bots-empty-create"
            onClick={() => setCreating(true)}
            className="mt-1 flex h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm text-sidebar-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
          >
            <BotAvatar hue={222} className="size-7" />
            <span className="min-w-0 truncate">
              <T>Create your first bot</T>
            </span>
          </button>
        ) : (
          <div className="flex flex-col gap-1">
            {rows.length > 0 ? (
              <ul ref={attachRowMotion} className="relative flex flex-col gap-0.5">
                {rows.map((teammate, index) => (
                  <li
                    key={teammate.bot.id}
                    data-sidebar-bot-row={teammate.bot.id}
                    style={{ transitionDelay: `${index * 35}ms` }}
                    className="list-none transition-[opacity,translate] duration-450 ease-spring starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none"
                  >
                    <BotSidebarRow
                      compact
                      bot={teammate.bot}
                      activity={teammate.activity}
                      allTasks={tasks}
                      unread={teammate.unread}
                      nowMs={nowMs}
                      onActivate={() => openTeammate(teammate)}
                      onContextMenu={openBotMenu}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
            {busy.some((teammate) => !rows.includes(teammate)) ? (
              <button
                type="button"
                data-testid="sidebar-bots-view-all"
                onClick={() => openBots({})}
                className="flex h-7 w-full cursor-pointer items-center justify-between rounded-md px-2 text-2xs font-medium text-sidebar-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
              >
                <span className="truncate">{gt`View all ${{ count: team.length }} bots`}</span>
                <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0" />
              </button>
            ) : null}
            {resting.length > 0 ? (
              <SidebarBotFaces
                teammates={resting}
                teamSize={team.length}
                onOpen={openTeammate}
                onContextMenu={openBotMenu}
                onOpenAll={() => openBots({})}
              />
            ) : null}
          </div>
        )}
      </section>

      {creating ? (
        <CreateBotDialog
          environmentId={environmentId}
          existingBots={bots}
          onCreated={(bot) => {
            setCreating(false);
            openBots({ bot: bot.id });
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </>
  );
}
