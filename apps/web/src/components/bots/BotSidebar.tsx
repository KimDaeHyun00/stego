import { thrownErrorMessage } from "@stego-dev/client-runtime/errors";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@stego-dev/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@stego-dev/client-runtime/state/shell";
import type { ProjectFolderDot } from "@stego-dev/client-runtime/state/thread-list";
import type { Bot, BotId, BotTask, ProjectId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, FolderIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useBotMenu } from "./useBotMenu";
import { openContextMenu } from "~/contextMenuActions";
import { isElectron } from "~/env";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useListMotion } from "~/hooks/useListMotion";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { m } from "~/i18n/messages";
import { attachSidebarTree } from "~/lib/sidebarTree";
import { cn } from "~/lib/utils";
import { countUnreadReplies, useSeenBotReplies } from "~/state/botReplies";
import { botActivity, botRuntimeWaits, botWaitTarget, useBotsEnvironmentId } from "~/state/bots";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { useBotSwarmSignals } from "~/state/liveSwarms";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { ProjectFavicon } from "../ProjectFavicon";
import { SlidingHighlight } from "../SlidingHighlight";
import type { BotSidebarSection } from "../sidebar/GlobalNavigationRail";
import { usePageInView } from "../sidebar/mainAppLocation";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { SidebarFolderRow } from "../sidebar/SidebarFolderRow";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarContent, SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotRoutineSidebarList, NewRoutineButton } from "./BotRoutineSidebarList";
import { BotChartRow, BotHomeRow, BotSidebarRow } from "./BotSidebarRow";
import { BotSidebarSearch } from "./BotSidebarSearch";
import { classifyBotStatus, waitsForOwner } from "./BotStatus.logic";
import { BotTaskList } from "./BotTaskList";
import { inTreeOrder } from "./botTree";
import { CreateBotDialog } from "./CreateBotDialog";
import { useBotProjectName } from "./useBotProjectName";

const BOTS_SIDEBAR_ARCHIVED_EXPANDED_KEY = "t3code:bot-sidebar:archived-expanded";
const BOTS_SIDEBAR_NEEDS_YOU_EXPANDED_KEY = "t3code:bot-sidebar:needs-you-expanded";
const BOTS_SIDEBAR_SEARCH_KEY = "t3code:bot-sidebar:search";
const BOTS_SIDEBAR_CLOSED_PROJECTS_KEY = "t3code:bot-sidebar:closed-projects";
const ClosedProjects = Schema.Array(Schema.String);
const NO_CLOSED_PROJECTS: typeof ClosedProjects.Type = [];

// The page the list saw last. Kept across remounts, so a project the owner closes around the open
// bot stays closed until they go to another one. The rule is Orca's bot-auto-unfold-memory (MIT).
let lastSeenPage: string | null = null;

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
  const [closedProjects, setClosedProjects] = useLocalStorage(
    BOTS_SIDEBAR_CLOSED_PROJECTS_KEY,
    NO_CLOSED_PROJECTS,
    ClosedProjects,
  );
  const [seenReplies] = useSeenBotReplies(environmentId);
  const [creating, setCreating] = useState<{ readonly projectId?: ProjectId | null } | null>(null);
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
  const projects = useProjects();
  const projectName = useBotProjectName(environmentId);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const activityByBotId = new Map(
    bots.map(
      (bot) =>
        [
          bot.id,
          botActivity(
            tasksByBotId.get(bot.id) ?? [],
            waits,
            bot.id,
            swarms.get(bot.id),
            rosterQuery.data?.suggestions,
          ),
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
  const listedActive = inTreeOrder(
    activeBots
      .filter(matchesSearch)
      .filter((bot) => !needsYouExpanded || !needingYouIds.has(bot.id)),
  );
  // A search shows every match, so no project is closed then.
  const projectGroups = [
    ...new Set(listedActive.flatMap((bot) => (bot.role === "chief" ? [] : [bot.projectId]))),
  ].map((projectId) => {
    const key = `${environmentId}:${projectId}`;
    return {
      key,
      name: projectName(projectId),
      /** Undefined for a private workspace, which is no project of the owner's. */
      project: projects.find(
        (project) =>
          project.environmentId === environmentId &&
          project.id === projectId &&
          project.isScratch !== true,
      ),
      closed: query === "" && closedProjects.includes(key),
      bots: listedActive.filter((bot) => bot.role !== "chief" && bot.projectId === projectId),
    };
  });
  const listedArchived = bots.filter((bot) => bot.archivedAt !== null && matchesSearch(bot));
  const nothingMatches =
    rosterQuery.data !== null &&
    query !== "" &&
    needingYou.length === 0 &&
    listedActive.length === 0 &&
    listedArchived.length === 0;

  const teamPage = usePageInView((location) =>
    location.pathname !== "/bots" || location.search.bot !== undefined
      ? null
      : location.search.chart === true
        ? "chart"
        : "home",
  );
  const shownPage = teamPage ?? routeBotId;
  const openBot = bots.find((bot) => bot.id === routeBotId);
  const awaitsOpenBot = routeBotId !== null && openBot === undefined;
  // The closed project the open bot is listed in; under "Needs you" it is in sight.
  const closedAroundOpenBot =
    openBot !== undefined && openBot.role !== "chief" && listedActive.includes(openBot)
      ? (closedProjects.find((key) => key === `${environmentId}:${openBot.projectId}`) ?? null)
      : null;
  const openBotHiddenIn = query === "" ? closedAroundOpenBot : null;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- opens the closed project of a bot reached from the chart, the home page or a notification; none of them knows what this device closed
  useEffect(() => {
    // The address leaves the bots one commit before this list does.
    if (shownPage === null || awaitsOpenBot) return;
    const moved = lastSeenPage !== null && lastSeenPage !== shownPage;
    lastSeenPage = shownPage;
    if (moved && closedAroundOpenBot !== null) {
      setClosedProjects((closed) => closed.filter((key) => key !== closedAroundOpenBot));
    }
  }, [awaitsOpenBot, closedAroundOpenBot, setClosedProjects, shownPage]);
  const layoutKey = JSON.stringify([
    activeBots.length > 0,
    query === "",
    needsYouExpanded ? needingYou.map((bot) => bot.id) : needingYou.length > 0,
    listedActive.map((bot) => bot.id),
    closedProjects,
    archivedExpanded ? listedArchived.map((bot) => bot.id) : listedArchived.length > 0,
  ]);
  const attachListMotion = useListMotion(layoutKey);
  const attachList = (list: HTMLUListElement) => {
    const detachMotion = attachListMotion(list);
    const detachTree = attachSidebarTree(list);
    return () => {
      detachTree?.();
      detachMotion();
    };
  };

  const openTeamPage = (page: { readonly chart?: true } = {}) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: { ...(environmentId !== null ? { environment: environmentId } : {}), ...page },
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

  const openBotMenu = useBotMenu(environmentId);

  const toggleProject = (key: string) => {
    if (query !== "") return;
    setClosedProjects((closed) =>
      closed.includes(key) ? closed.filter((entry) => entry !== key) : [...closed, key],
    );
  };

  const createBotIn = (project: EnvironmentProject | undefined) =>
    setCreating({ projectId: project?.id ?? null });

  const openProjectMenu = (event: React.MouseEvent, project: EnvironmentProject | undefined) =>
    openContextMenu(event, [
      { label: gt`New bot`, icon: "user-plus", run: () => createBotIn(project) },
      ...(project === undefined
        ? []
        : [
            {
              label: gt`Copy path`,
              icon: "copy",
              run: () =>
                void writeTextToClipboard(project.workspaceRoot).catch((error: unknown) =>
                  toastManager.add({
                    type: "error",
                    title: gt`Failed to copy path`,
                    description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
                  }),
                ),
            },
            {
              label: gt`Project settings`,
              icon: "settings",
              run: () => {
                if (isMobile) setOpenMobile(false);
                void navigate({
                  to: "/projects/$projectKey",
                  params: {
                    projectKey: deriveLogicalProjectKeyFromSettings(
                      project,
                      projectGroupingSettings,
                    ),
                  },
                });
              },
            },
          ]),
    ]);

  const unreadReplies = (bot: Bot) =>
    countUnreadReplies(tasksByBotId.get(bot.id) ?? [], seenReplies, bot.id);

  /** What a closed project says about its bots; who needs the owner comes first. */
  const dotOf = (hidden: ReadonlyArray<Bot>): ProjectFolderDot | null => {
    const kinds = hidden.map((bot) => classifyBotStatus(activityByBotId.get(bot.id)));
    if (kinds.includes("approval") || kinds.includes("answer")) return "attention";
    if (kinds.includes("stuck")) return "failed";
    if (kinds.includes("working")) return "working";
    return hidden.some((bot) => bot.id !== routeBotId && unreadReplies(bot) > 0) ? "unread" : null;
  };

  const renderRow = (bot: Bot, archived: boolean, parent?: string) => {
    const target = archived ? {} : botWaitTarget(activityByBotId.get(bot.id));
    return (
      <li key={bot.id} className="list-none">
        <BotSidebarRow
          bot={bot}
          activity={activityByBotId.get(bot.id)}
          allTasks={allTasks}
          statusKnown={rosterQuery.data !== null}
          archived={archived}
          unread={archived ? 0 : unreadReplies(bot)}
          nowMs={nowMs}
          isRouteActive={routeBotId === bot.id}
          navigationParent={parent}
          onActivate={(botId) => activate(botId, target)}
          onContextMenu={openBotMenu}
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
                    onClick={() => setCreating({})}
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
          {environmentId !== null && rosterQuery.data !== null ? (
            <>
              <BotSidebarSectionPanel active={effectiveSection === "tasks"}>
                <BotTaskList
                  key={environmentId}
                  bots={bots}
                  tasks={rosterQuery.data.tasks}
                  environmentId={environmentId}
                />
              </BotSidebarSectionPanel>
              <BotSidebarSectionPanel active={effectiveSection === "routines"}>
                <BotRoutineSidebarList
                  bots={bots}
                  routines={rosterQuery.data.routines ?? []}
                  environmentId={environmentId}
                />
              </BotSidebarSectionPanel>
            </>
          ) : null}
          <BotSidebarSectionPanel active={effectiveSection === "bots"}>
            <SidebarContent className="min-h-full">
              <SidebarGroup className="isolate flex-1" role="presentation">
                <SlidingHighlight
                  activeKey={openBotHiddenIn ?? shownPage}
                  layoutKey={layoutKey}
                  className="-z-10"
                />
                <ul ref={attachList} className="relative flex flex-col gap-0.5">
                  <li key="home" className="list-none">
                    <BotHomeRow
                      active={teamPage === "home"}
                      known={rosterQuery.data !== null}
                      workingCount={workingCount}
                      waitingCount={waitingCount}
                      onActivate={() => openTeamPage()}
                    />
                  </li>
                  {activeBots.length === 0 ? null : (
                    <li key="chart" className="list-none">
                      <BotChartRow
                        active={teamPage === "chart"}
                        onActivate={() => openTeamPage({ chart: true })}
                      />
                    </li>
                  )}
                  {needingYou.length > 0 ? (
                    <li key="needs-you" className="list-none pt-1.5">
                      <CollapsibleSectionHeader
                        data-sidebar-row="needs-you"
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
                  {needsYouExpanded
                    ? needingYou.map((bot) => renderRow(bot, false, "needs-you"))
                    : null}
                  {listedActive.length > 0 ? (
                    <li
                      key="team"
                      className="flex h-8 list-none items-center px-(--sidebar-row-content-inset) pt-1.5 text-xs font-medium text-sidebar-muted-foreground"
                    >
                      {gt({ context: "bot sidebar section, every bot that is not waiting" })`Team`}
                    </li>
                  ) : null}
                  {listedActive.map((bot) => (bot.role === "chief" ? renderRow(bot, false) : null))}
                  {projectGroups.flatMap((group) => [
                    <SidebarFolderRow
                      key={group.key}
                      rowId={group.key}
                      icon={
                        group.project === undefined ? (
                          <FolderIcon
                            aria-hidden
                            className="size-4 shrink-0 text-(--sidebar-icon-color)"
                          />
                        ) : (
                          <ProjectFavicon project={group.project} className="size-4 shrink-0" />
                        )
                      }
                      name={group.name}
                      collapsed={group.closed}
                      hiddenCount={group.bots.length}
                      dot={group.closed ? dotOf(group.bots) : null}
                      current={group.key === openBotHiddenIn}
                      slidingHighlight
                      actionLabel={gt`New bot in ${{ project: group.name }}`}
                      onAction={() => createBotIn(group.project)}
                      onToggle={() => toggleProject(group.key)}
                      onContextMenu={(event) => openProjectMenu(event, group.project)}
                    />,
                    ...(group.closed
                      ? []
                      : group.bots.map((bot) => renderRow(bot, false, group.key))),
                  ])}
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
                      <FirstBotRow onCreate={() => setCreating({})} />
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
                        data-sidebar-row="archived"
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
                  {archivedExpanded
                    ? listedArchived.map((bot) => renderRow(bot, true, "archived"))
                    : null}
                </ul>
              </SidebarGroup>
            </SidebarContent>
          </BotSidebarSectionPanel>
        </div>
        <SidebarChromeFooter />
      </div>
      {creating !== null && environmentId !== null ? (
        <CreateBotDialog
          environmentId={environmentId}
          existingBots={bots}
          projectId={creating.projectId}
          onCreated={(bot) => {
            setCreating(null);
            activate(bot.id);
          }}
          onClose={() => setCreating(null)}
        />
      ) : null}
    </>
  );
}
