import { useAtomValue } from "@effect/atom-react";
import type { Bot, BotId, BotTask } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { isElectron } from "~/env";
import { useListMotion } from "~/hooks/useListMotion";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { countUnreadReplies, useSeenBotReplies } from "~/state/botReplies";
import { botActivity, botRuntimeWaits, botWaitTarget, useBotsEnvironmentId } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useBotSwarmSignals } from "~/state/liveSwarms";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { SlidingHighlight } from "../SlidingHighlight";
import type { BotSidebarSection } from "../sidebar/GlobalNavigationRail";
import { usePageInView } from "../sidebar/mainAppLocation";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotRoutineSidebarList, NewRoutineButton } from "./BotRoutineSidebarList";
import { BotHomeRow, BotSidebarRow } from "./BotSidebarRow";
import { BotSidebarSearch } from "./BotSidebarSearch";
import { classifyBotStatus, waitsForOwner } from "./BotStatus.logic";
import { BotTaskList } from "./BotTaskList";
import { CreateBotDialog } from "./CreateBotDialog";

const BOTS_SIDEBAR_ARCHIVED_EXPANDED_KEY = "t3code:bot-sidebar:archived-expanded";
const BOTS_SIDEBAR_NEEDS_YOU_EXPANDED_KEY = "t3code:bot-sidebar:needs-you-expanded";
const BOTS_SIDEBAR_SEARCH_KEY = "t3code:bot-sidebar:search";

function useRouteBotId(): BotId | null {
  return usePageInView((location) =>
    location.pathname === "/bots" && typeof location.search.bot === "string"
      ? (location.search.bot as BotId)
      : null,
  );
}

function BotSidebarSectionPanel({
  active,
  children,
}: {
  readonly active: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <div
      aria-hidden={!active}
      inert={!active}
      className={cn(
        "absolute inset-0 flex min-h-0 flex-col transition-[opacity,translate] duration-250 ease-drawer motion-reduce:transition-none",
        !active && "pointer-events-none invisible translate-y-1.5 opacity-0",
      )}
    >
      {children}
    </div>
  );
}

function FirstBotRow({ onCreate }: { readonly onCreate: () => void }) {
  return (
    <button
      type="button"
      onClick={onCreate}
      className="mt-1.5 flex min-h-13 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-start text-sm text-sidebar-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none"
    >
      <BotAvatar hue={222} className="size-8" />
      <span className="min-w-0 flex-1 truncate">
        <T>Create your first bot</T>
      </span>
      <PlusIcon aria-hidden className="size-3.5 shrink-0" />
    </button>
  );
}

/** Rows in waiting, late enough that a quick load never shows them. */
function RosterPlaceholder() {
  return (
    <div
      aria-hidden
      className="flex flex-col gap-0.5 pt-1.5 transition-opacity delay-300 duration-300 starting:opacity-0"
    >
      {["w-20", "w-28", "w-24"].map((width) => (
        <div key={width} className="flex min-h-13 items-center gap-2.5 px-2">
          <span className="flex size-8 shrink-0">
            <Skeleton shape="card" className="size-full" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <span className={cn("flex", width)}>
              <Skeleton shape="pill" className="h-3 w-full" />
            </span>
            <Skeleton shape="pill" className="h-2.5 w-4/5" />
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * The bot mode's sidebar: the roster, cross-bot tasks, and routines share one secondary list.
 * "Needs you" is an attention view of the roster — bots waiting on an owner's plan decision —
 * while the remaining list underneath stays in stable order. The rows are one flat list, so a bot
 * that starts or stops waiting glides between the sections instead of vanishing from one.
 */
export function BotSidebar({
  section,
  onSectionChange,
}: {
  readonly section: BotSidebarSection;
  readonly onSectionChange: (section: BotSidebarSection) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = useBotsEnvironmentId();
  const routeBotId = useRouteBotId();
  const nowMs = Date.parse(`${useNowMinute()}:00.000Z`);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [archivedExpanded, setArchivedExpanded] = useLocalStorage(
    BOTS_SIDEBAR_ARCHIVED_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [needsYouExpanded, setNeedsYouExpanded] = useLocalStorage(
    BOTS_SIDEBAR_NEEDS_YOU_EXPANDED_KEY,
    true,
    Schema.Boolean,
  );
  const [seenReplies] = useSeenBotReplies(environmentId);
  const [creating, setCreating] = useState(false);
  const effectiveSection: BotSidebarSection =
    section !== "bots" && environmentId === null ? "bots" : section;
  const [searchQuery, setSearchQuery] = useLocalStorage(BOTS_SIDEBAR_SEARCH_KEY, "", Schema.String);
  const rosterQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.botsLive({ environmentId, input: {} }),
  );

  const allTasks = rosterQuery.data?.tasks ?? [];
  const tasksByBotId = new Map<BotId, BotTask[]>();
  for (const task of allTasks) {
    const list = tasksByBotId.get(task.botId);
    if (list) list.push(task);
    else tasksByBotId.set(task.botId, [task]);
  }
  const bots = rosterQuery.data?.bots ?? [];
  const waits = botRuntimeWaits(useQuietThreadShells(), environmentId);
  const swarms = useBotSwarmSignals(environmentId);
  const activityByBotId = new Map(
    bots.map(
      (bot) =>
        [
          bot.id,
          botActivity(tasksByBotId.get(bot.id) ?? [], waits, bot.id, swarms.get(bot.id)),
        ] as const,
    ),
  );

  const query = searchQuery.trim().toLowerCase();
  const matchesSearch = (bot: Bot) => query === "" || bot.name.toLowerCase().includes(query);

  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const statuses = activeBots.map((bot) => classifyBotStatus(activityByBotId.get(bot.id)));
  const waitingCount = statuses.filter(waitsForOwner).length;
  const workingCount = statuses.filter((value) => value === "working").length;
  const needingYou = activeBots.filter(
    (bot, index) => matchesSearch(bot) && waitsForOwner(statuses[index] ?? "idle"),
  );
  const needingYouIds = new Set(needingYou.map((bot) => bot.id));
  // The master fronts its team: the roster reads coordinator first, then every teammate.
  const listedActive = activeBots
    .filter(matchesSearch)
    .filter((bot) => !needsYouExpanded || !needingYouIds.has(bot.id))
    .toSorted((a, b) => (a.role === "master" ? 0 : 1) - (b.role === "master" ? 0 : 1));
  const listedArchived = bots.filter((bot) => bot.archivedAt !== null && matchesSearch(bot));
  const nothingMatches =
    rosterQuery.data !== null &&
    query !== "" &&
    needingYou.length === 0 &&
    listedActive.length === 0 &&
    listedArchived.length === 0;

  const homeActive = usePageInView(
    (location) => location.pathname === "/bots" && location.search.bot === undefined,
  );
  const layoutKey = JSON.stringify([
    query === "",
    needsYouExpanded ? needingYou.map((bot) => bot.id) : needingYou.length > 0,
    listedActive.map((bot) => bot.id),
    archivedExpanded ? listedArchived.map((bot) => bot.id) : listedArchived.length > 0,
  ]);
  const attachListMotion = useListMotion(layoutKey);

  const openHome = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: environmentId !== null ? { environment: environmentId } : {},
    });
  };

  const activate = (botId: BotId, target: ReturnType<typeof botWaitTarget> = {}) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: {
        ...(environmentId !== null ? { environment: environmentId } : {}),
        bot: botId,
        ...target,
      },
    });
  };

  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot sidebar update",
    reportFailure: false,
  });
  const canUpdateBot = useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId));

  const openSettings = (botId: BotId) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: {
        ...(environmentId !== null ? { environment: environmentId } : {}),
        bot: botId,
        settings: true,
      },
    });
  };

  const setArchived = async (bot: Bot, archived: boolean) => {
    if (environmentId === null) return;
    const result = await updateBot({ environmentId, input: { id: bot.id, archived } });
    if (result._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: archived ? gt`Could not archive the bot.` : gt`Could not unarchive the bot.`,
      });
    }
  };

  const openBotContextMenu = (bot: Bot, event: React.MouseEvent) => {
    const api = readLocalApi();
    if (!api) return;
    const archived = bot.archivedAt !== null;
    void api.contextMenu
      .show(
        [
          { id: "settings", label: gt`Bot settings`, icon: "settings" },
          archived
            ? {
                id: "unarchive",
                label: gt`Unarchive bot`,
                icon: "archive",
                disabled: !canUpdateBot,
                separatorBefore: true,
              }
            : {
                id: "archive",
                label: gt`Archive bot`,
                icon: "archive",
                disabled: !canUpdateBot,
                separatorBefore: true,
              },
        ],
        { x: event.clientX, y: event.clientY },
        contextMenuSourceOf(event),
      )
      .then((action) => {
        if (action === "settings") openSettings(bot.id);
        else if (action === "archive") void setArchived(bot, true);
        else if (action === "unarchive") void setArchived(bot, false);
      });
  };

  const renderRow = (bot: Bot, archived: boolean) => {
    const target = archived ? {} : botWaitTarget(activityByBotId.get(bot.id));
    return (
      <li key={bot.id} className="list-none">
        <BotSidebarRow
          bot={bot}
          activity={activityByBotId.get(bot.id)}
          allTasks={allTasks}
          statusKnown={rosterQuery.data !== null}
          archived={archived}
          unread={
            archived ? 0 : countUnreadReplies(tasksByBotId.get(bot.id) ?? [], seenReplies, bot.id)
          }
          nowMs={nowMs}
          isRouteActive={routeBotId === bot.id}
          onActivate={(botId) => activate(botId, target)}
          onContextMenu={openBotContextMenu}
        />
      </li>
    );
  };

  return (
    <>
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <SidebarChromeHeader isElectron={isElectron} />
        {effectiveSection === "bots" ? (
          <SidebarGroup className="z-[1] -mb-2 shrink-0">
            <div className="flex items-center gap-1">
              <BotSidebarSearch
                value={searchQuery}
                onChange={setSearchQuery}
                label={gt`Search bots`}
                clearLabel={gt`Clear bot search`}
              />
              <SharedTooltipTrigger
                label={gt`Create a bot`}
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={gt`Create a bot`}
                    className="shrink-0"
                    onClick={() => setCreating(true)}
                  />
                }
              >
                <PlusIcon />
              </SharedTooltipTrigger>
            </div>
          </SidebarGroup>
        ) : (
          <SidebarGroup className="z-[1] -mb-2 shrink-0">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost-muted"
                size="icon-sm"
                aria-label={gt`Back to the bots`}
                className="shrink-0"
                onClick={() => onSectionChange("bots")}
              >
                <ArrowLeftIcon />
              </Button>
              <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground">
                {effectiveSection === "tasks" ? gt`Tasks` : gt`Routines`}
              </h2>
              {effectiveSection === "routines" && environmentId !== null ? (
                <NewRoutineButton bots={bots} environmentId={environmentId} />
              ) : null}
            </div>
          </SidebarGroup>
        )}
        <div className="relative min-h-0 flex-1">
          {environmentId !== null ? (
            <>
              <BotSidebarSectionPanel active={effectiveSection === "tasks"}>
                <BotTaskList
                  key={environmentId}
                  bots={bots}
                  tasks={rosterQuery.data?.tasks ?? []}
                  environmentId={environmentId}
                />
              </BotSidebarSectionPanel>
              <BotSidebarSectionPanel active={effectiveSection === "routines"}>
                <BotRoutineSidebarList
                  bots={bots}
                  routines={rosterQuery.data?.routines ?? []}
                  environmentId={environmentId}
                />
              </BotSidebarSectionPanel>
            </>
          ) : null}
          <BotSidebarSectionPanel active={effectiveSection === "bots"}>
            <SidebarContent className="min-h-full">
              <SidebarGroup className="isolate flex-1" role="presentation">
                <SlidingHighlight
                  activeKey={homeActive ? "home" : routeBotId}
                  layoutKey={layoutKey}
                  className="-z-10"
                />
                <ul ref={attachListMotion} className="relative flex flex-col gap-0.5">
                  <li key="home" className="list-none">
                    <BotHomeRow
                      active={homeActive}
                      known={rosterQuery.data !== null}
                      workingCount={workingCount}
                      waitingCount={waitingCount}
                      onActivate={openHome}
                    />
                  </li>
                  {needingYou.length > 0 ? (
                    <li key="needs-you" className="list-none pt-1.5">
                      <CollapsibleSectionHeader
                        expanded={needsYouExpanded}
                        onClick={() => setNeedsYouExpanded((value) => !value)}
                        accessory={
                          <span className="text-2xs font-normal text-sidebar-muted-foreground tabular-nums">
                            {needingYou.length}
                          </span>
                        }
                      >
                        {gt({ context: "bot sidebar section" })`Needs you`}
                      </CollapsibleSectionHeader>
                    </li>
                  ) : null}
                  {needsYouExpanded ? needingYou.map((bot) => renderRow(bot, false)) : null}
                  {listedActive.length > 0 ? (
                    <li
                      key="team"
                      className="flex h-8 list-none items-center px-(--sidebar-row-content-inset) pt-1.5 text-xs font-medium text-sidebar-muted-foreground"
                    >
                      {gt({ context: "bot sidebar section, every bot that is not waiting" })`Team`}
                    </li>
                  ) : null}
                  {listedActive.map((bot) => renderRow(bot, false))}
                  {rosterQuery.data !== null ||
                  environmentId === null ? null : rosterQuery.error === null ? (
                    <li key="loading" className="list-none">
                      <RosterPlaceholder />
                    </li>
                  ) : (
                    <li
                      key="unread"
                      className="flex list-none flex-col items-start gap-2 px-2 pt-3 text-xs leading-5 text-sidebar-muted-foreground"
                    >
                      <p role="alert" className="wrap-anywhere">
                        {rosterQuery.error}
                      </p>
                      <Button size="xs" variant="outline" onClick={rosterQuery.refresh}>
                        <T>Retry</T>
                      </Button>
                    </li>
                  )}
                  {rosterQuery.data !== null && bots.length === 0 && query === "" ? (
                    <li key="first-bot" className="list-none">
                      <FirstBotRow onCreate={() => setCreating(true)} />
                    </li>
                  ) : null}
                  {nothingMatches ? (
                    <li
                      key="no-match"
                      className="list-none px-2 pt-2 text-xs text-sidebar-muted-foreground"
                    >
                      {gt({ context: "bot sidebar search empty" })`No bots match.`}
                    </li>
                  ) : null}
                  {listedArchived.length > 0 ? (
                    <li key="archived" className="list-none pt-1.5">
                      <CollapsibleSectionHeader
                        expanded={archivedExpanded}
                        onClick={() => setArchivedExpanded((value) => !value)}
                        accessory={
                          <span className="text-2xs font-normal text-sidebar-muted-foreground tabular-nums">
                            {listedArchived.length}
                          </span>
                        }
                      >
                        {gt({ context: "sidebar section, archived bots" })`Archived`}
                      </CollapsibleSectionHeader>
                    </li>
                  ) : null}
                  {archivedExpanded ? listedArchived.map((bot) => renderRow(bot, true)) : null}
                </ul>
              </SidebarGroup>
            </SidebarContent>
          </BotSidebarSectionPanel>
        </div>
        <SidebarChromeFooter />
      </div>
      {creating && environmentId !== null ? (
        <CreateBotDialog
          environmentId={environmentId}
          existingBots={bots}
          onCreated={(bot) => {
            setCreating(false);
            activate(bot.id);
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </>
  );
}
