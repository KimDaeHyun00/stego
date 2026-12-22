import type {
  Bot,
  BotId,
  BotRoutine,
  BotRoutineId,
  BotTask,
  EnvironmentId,
} from "@stego-dev/contracts";
import * as Schema from "effect/Schema";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import {
  CircleDashedIcon,
  HomeIcon,
  MessageCircleQuestionIcon,
  PlusIcon,
  SearchIcon,
  ShieldQuestionIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useClientSettings } from "~/hooks/useSettings";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { usePanelAnimationSettings } from "~/panelAnimations";
import { botActivity, botRuntimeWaits, useBotsEnvironmentId, type BotActivity } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { formatDateTimeTimestamp, formatTimeOfDay } from "~/timestampFormat";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import type { BotSidebarSection } from "../sidebar/GlobalNavigationRail";
import { scheduleLabel, weekdayShortLabel } from "../settings/scheduledTasksSettings.logic";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarContent, SidebarGroup, SidebarInput, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { BotSettingsSheet } from "./BotSettingsSheet";
import { BotTaskList } from "./BotTaskList";
import { CreateBotDialog } from "./CreateBotDialog";

const BOTS_SIDEBAR_ARCHIVED_EXPANDED_KEY = "t3code:bot-sidebar:archived-expanded";
const BOTS_SIDEBAR_NEEDS_YOU_EXPANDED_KEY = "t3code:bot-sidebar:needs-you-expanded";
const BOTS_SIDEBAR_SEARCH_KEY = "t3code:bot-sidebar:search";

type BotRoutineEditorTarget = {
  readonly environmentId: EnvironmentId;
  readonly botId: BotId;
  readonly routineId: BotRoutineId;
};

declare module "@tanstack/react-router" {
  interface HistoryState {
    botSidebarRoutineEditor?: BotRoutineEditorTarget;
  }
}

function compactPreviewText(text: string | null | undefined): string | null {
  const compacted = text?.replace(/\s+/g, " ").trim() ?? "";
  return compacted === "" ? null : compacted;
}

function BotRowStatusIcon({
  needsApproval,
  answerNeeded,
  working,
}: {
  readonly needsApproval: boolean;
  readonly answerNeeded: boolean;
  readonly working: boolean;
}) {
  if (needsApproval) return <ShieldQuestionIcon aria-hidden className="size-3.5 shrink-0" />;
  if (answerNeeded) return <MessageCircleQuestionIcon aria-hidden className="size-3.5 shrink-0" />;
  if (working) return <CircleDashedIcon aria-hidden className="size-3.5 shrink-0" />;
  return null;
}

function useRouteBotId(): BotId | null {
  return useLocation({
    select: (location) =>
      location.pathname === "/bots" && typeof location.search.bot === "string"
        ? (location.search.bot as BotId)
        : null,
  });
}

function BotSidebarRow({
  bot,
  activity,
  archived,
  statusKnown,
  isRouteActive,
  onActivate,
  onContextMenu,
}: {
  readonly bot: Bot;
  readonly activity: BotActivity | undefined;
  readonly archived: boolean;
  readonly statusKnown: boolean;
  readonly isRouteActive: boolean;
  readonly onActivate: (botId: BotId) => void;
  readonly onContextMenu: (bot: Bot, event: React.MouseEvent) => void;
}) {
  const gt = useGT();
  const working = activity?.working === true;
  const needsPlan = activity?.pending?.status === "awaiting_approval";
  const needsApproval =
    needsPlan || activity?.pendingPermission === true || activity?.needsApproval === true;
  const answerNeeded =
    !needsApproval &&
    ((activity?.pending ?? null) !== null || (activity?.standaloneWait ?? null) !== null);
  const masterTitle =
    bot.role === "master" ? gt({ context: "bot sidebar master role" })`master` : null;
  const masterSuffix = masterTitle === null ? "" : `, ${masterTitle}`;
  const label =
    (archived
      ? gt`${{ bot: bot.name }} (archived)`
      : activity?.pendingPermission || activity?.needsApproval
        ? [bot.name, gt({ context: "bot sidebar row status" })`Needs approval`].join(" · ")
        : needsPlan
          ? gt`${{ bot: bot.name }} (needs plan approval)`
          : answerNeeded
            ? gt`${{ bot: bot.name }} (needs an answer)`
            : working
              ? gt`${{ bot: bot.name }} (working)`
              : bot.name) + masterSuffix;
  const statusText =
    archived || !statusKnown
      ? null
      : needsApproval
        ? gt({ context: "bot sidebar row status" })`Needs approval`
        : answerNeeded
          ? gt({ context: "bot sidebar row status" })`Answer needed`
          : working
            ? gt({ context: "bot sidebar row status" })`Working`
            : null;
  const latest = activity?.latest ?? null;
  const preview = compactPreviewText(
    latest?.replyExcerpt ?? latest?.outcomeDetail?.summary ?? latest?.prompt,
  );
  const secondaryText =
    statusText ??
    preview ??
    (!archived && statusKnown ? gt({ context: "bot sidebar row status" })`Idle` : null);
  const attention = !archived && (needsApproval || answerNeeded);
  const row = (
    <button
      type="button"
      data-active={isRouteActive || undefined}
      aria-label={label}
      onClick={() => onActivate(bot.id)}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu(bot, event);
      }}
      className={cn(
        "flex min-h-12 w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-xl px-2 py-2 text-left outline-hidden transition-colors motion-reduce:transition-none pointer-coarse:min-h-[3.25rem]",
        "hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-sidebar-row-active",
        "data-[active=true]:bg-sidebar-row-active data-[active=true]:text-sidebar-foreground dark:data-[active=true]:bg-sidebar-foreground/10",
        archived && "opacity-55",
      )}
    >
      <BotAvatar hue={bot.avatarHue} activity={activity} still={archived} className="size-8" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm leading-5 font-medium text-sidebar-foreground">
          {bot.name}
        </span>
        {secondaryText !== null ? (
          <span
            className={cn(
              "mt-0.5 flex min-w-0 items-center gap-1.5 text-xs leading-4",
              attention
                ? needsApproval
                  ? "font-medium text-warning-foreground"
                  : "font-medium text-info-foreground"
                : working
                  ? "font-medium text-primary"
                  : "text-sidebar-muted-foreground",
            )}
          >
            <BotRowStatusIcon
              needsApproval={statusText !== null && needsApproval}
              answerNeeded={statusText !== null && answerNeeded}
              working={statusText !== null && working && !attention}
            />
            <span className="min-w-0 truncate">{secondaryText}</span>
          </span>
        ) : null}
      </span>
    </button>
  );
  return (
    <li className="list-none">
      {masterTitle === null ? (
        row
      ) : (
        <SharedTooltipTrigger render={row} label={masterTitle} side="right" />
      )}
    </li>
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
        "absolute inset-0 flex min-h-0 flex-col",
        !active && "pointer-events-none invisible",
      )}
    >
      {children}
    </div>
  );
}

function BotRoutineSidebarList({
  bots,
  routines,
  environmentId,
}: {
  readonly bots: readonly Bot[];
  readonly routines: readonly BotRoutine[];
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { durationMs: settingsAnimationMs } = usePanelAnimationSettings();
  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const botById = new Map(activeBots.map((bot) => [bot.id, bot] as const));
  const visibleRoutines = routines
    .filter((routine) => botById.has(routine.botId))
    .toSorted((a, b) => {
      const enabledRank = Number(a.enabled === false) - Number(b.enabled === false);
      if (enabledRank !== 0) return enabledRank;
      const nextRunOrder = (a.nextRunAt ?? "9999-12-31T23:59:59.999Z").localeCompare(
        b.nextRunAt ?? "9999-12-31T23:59:59.999Z",
      );
      return nextRunOrder !== 0 ? nextRunOrder : a.name.localeCompare(b.name);
    });
  const routineEditorTarget = useLocation({
    select: (location) => {
      const target = location.state.botSidebarRoutineEditor;
      if (
        location.pathname !== "/bots" ||
        target === undefined ||
        target.environmentId !== environmentId ||
        location.search.environment !== environmentId ||
        location.search.bot !== target.botId
      ) {
        return null;
      }
      return target;
    },
  });
  const routineEditorBot =
    routineEditorTarget === null
      ? null
      : (bots.find((bot) => bot.id === routineEditorTarget.botId) ?? null);

  const openRoutineSettings = (routine: BotRoutine) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: routine.botId,
      },
      state: {
        botSidebarRoutineEditor: {
          environmentId,
          botId: routine.botId,
          routineId: routine.id,
        },
      },
    });
  };

  const closeRoutineEditor = (target: BotRoutineEditorTarget) => {
    void navigate({
      to: "/bots",
      search: {
        environment: target.environmentId,
        bot: target.botId,
      },
      state: {},
      replace: true,
    }).then(() => {
      if (isMobile) setOpenMobile(true);
    });
  };

  return (
    <>
      <SidebarContent className="min-h-full">
        <SidebarGroup className="flex-1" role="presentation">
          {visibleRoutines.length > 0 ? (
            <ul aria-label={gt`Routines`} className="flex flex-col gap-px">
              {visibleRoutines.map((routine) => {
                const bot = botById.get(routine.botId);
                if (!bot) return null;
                let recurrence = scheduleLabel(routine.schedule, timestampFormat);
                if (routine.schedule.type === "fixed_time") {
                  const weekdays = [...new Set(routine.schedule.weekdays ?? [])]
                    .filter((day) => day >= 0 && day <= 6)
                    .toSorted((a, b) => a - b);
                  const workweek =
                    weekdays.length === 5 && weekdays.every((day) => day >= 1 && day <= 5);
                  if (weekdays.length > 2 && weekdays.length < 7 && !workweek) {
                    const shownDays = weekdays
                      .slice(0, 2)
                      .map((day) => weekdayShortLabel(day))
                      .join(", ");
                    const remainingWeekdays = weekdays.length - 2;
                    const time = formatTimeOfDay(routine.schedule.timeOfDay, timestampFormat);
                    recurrence = gt`${{ days: shownDays }} +${{ count: remainingWeekdays }} more at ${{ time }}`;
                  }
                }
                const status = routine.enabled ? gt`Active` : gt`Paused`;
                const nextRun =
                  routine.nextRunAt !== null
                    ? formatDateTimeTimestamp(routine.nextRunAt, timestampFormat) ||
                      routine.nextRunAt
                    : null;
                const label = [routine.name, bot.name, recurrence, status].join(", ");
                return (
                  <li key={routine.id} className="list-none">
                    <button
                      type="button"
                      aria-label={label}
                      onClick={() => openRoutineSettings(routine)}
                      className="flex min-h-12 w-full cursor-pointer items-center gap-2.5 rounded-xl px-2 py-2 text-left outline-hidden ring-ring transition-colors motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset active:bg-sidebar-row-active"
                    >
                      <BotAvatar hue={bot.avatarHue} still className="size-8" />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 items-baseline gap-2">
                          <span className="min-w-0 flex-1 truncate text-xs font-medium text-sidebar-foreground">
                            {routine.name}
                          </span>
                          <span
                            className={cn(
                              "shrink-0 text-3xs",
                              routine.enabled
                                ? "font-medium text-primary"
                                : "text-sidebar-muted-foreground/70",
                            )}
                          >
                            {status}
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate text-2xs text-sidebar-muted-foreground">
                          {bot.name} · {recurrence}
                        </span>
                        <span className="mt-0.5 block truncate text-3xs text-sidebar-muted-foreground/70">
                          {nextRun !== null ? (
                            <T>
                              Next run <Var>{nextRun}</Var>
                            </T>
                          ) : routine.enabled ? (
                            gt`Not scheduled`
                          ) : (
                            gt`Paused`
                          )}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="px-2 pt-1 text-2xs text-sidebar-muted-foreground">
              {gt`No routines yet.`}
            </p>
          )}
        </SidebarGroup>
      </SidebarContent>
      {routineEditorTarget !== null && routineEditorBot !== null ? (
        <BotSettingsSheet
          key={`${environmentId}:${routineEditorBot.id}:${routineEditorTarget.routineId}`}
          environmentId={environmentId}
          bot={routineEditorBot}
          initialRoutineId={routineEditorTarget.routineId}
          open
          onClose={() => closeRoutineEditor(routineEditorTarget)}
          animationDurationMs={settingsAnimationMs}
        />
      ) : null}
    </>
  );
}

/**
 * The bot mode's sidebar: the roster, cross-bot tasks, and routines share one secondary list.
 * "Needs you" is an attention view of the roster — bots waiting on an owner's plan decision —
 * while the remaining list underneath stays in stable order. Status comes from one tasks query
 * for the environment rather than one round trip per bot.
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
  const [creating, setCreating] = useState(false);
  const effectiveSection: BotSidebarSection =
    section !== "bots" && environmentId === null ? "bots" : section;
  const [searchQuery, setSearchQuery] = useLocalStorage(BOTS_SIDEBAR_SEARCH_KEY, "", Schema.String);
  const rosterQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.botsLive({ environmentId, input: {} }),
  );

  const tasksByBotId = new Map<BotId, BotTask[]>();
  for (const task of rosterQuery.data?.tasks ?? []) {
    const list = tasksByBotId.get(task.botId);
    if (list) list.push(task);
    else tasksByBotId.set(task.botId, [task]);
  }
  const bots = rosterQuery.data?.bots ?? [];
  const waits = botRuntimeWaits(useQuietThreadShells(), environmentId);
  const activityByBotId = new Map(
    bots.map(
      (bot) => [bot.id, botActivity(tasksByBotId.get(bot.id) ?? [], waits, bot.id)] as const,
    ),
  );

  const query = searchQuery.trim().toLowerCase();
  const matchesSearch = (bot: Bot) => query === "" || bot.name.toLowerCase().includes(query);

  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const archivedBots = bots.filter((bot) => bot.archivedAt !== null);
  const needingYou = activeBots.filter((bot) => {
    if (!matchesSearch(bot)) return false;
    const activity = activityByBotId.get(bot.id);
    return (
      (activity?.pending ?? null) !== null ||
      activity?.needsApproval === true ||
      (activity?.standaloneWait ?? null) !== null
    );
  });
  const needingYouIds = new Set(needingYou.map((bot) => bot.id));
  // The master fronts its team: the roster reads coordinator first, then every teammate.
  const listedActive = activeBots
    .filter(matchesSearch)
    .filter((bot) => !needsYouExpanded || !needingYouIds.has(bot.id))
    .toSorted((a, b) => (a.role === "master" ? 0 : 1) - (b.role === "master" ? 0 : 1));
  const listedArchived = archivedBots.filter(matchesSearch);

  const homeRouteActive = useLocation({
    select: (location) => location.pathname === "/bots" && location.search.bot === undefined,
  });
  const homeActive = effectiveSection === "bots" && homeRouteActive;

  const openHome = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: environmentId !== null ? { environment: environmentId } : {},
    });
  };

  const activate = (botId: BotId, taskId?: string) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: {
        ...(environmentId !== null ? { environment: environmentId } : {}),
        bot: botId,
        ...(taskId !== undefined ? { task: taskId } : {}),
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
    const pendingTask = archived ? null : (activityByBotId.get(bot.id)?.pending ?? null);
    return (
      <BotSidebarRow
        key={bot.id}
        bot={bot}
        activity={activityByBotId.get(bot.id)}
        statusKnown={rosterQuery.data !== null}
        archived={archived}
        isRouteActive={routeBotId === bot.id}
        onActivate={(botId) => activate(botId, pendingTask?.id)}
        onContextMenu={openBotContextMenu}
      />
    );
  };

  return (
    <>
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        <SidebarChromeHeader isElectron={isElectron} />
        <div className="w-full shrink-0 border-b border-sidebar-border/70">
          <SidebarGroup className="z-[1]">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant={homeActive ? "secondary" : "ghost"}
                size="icon-sm"
                aria-label={gt({ context: "bot sidebar home row" })`Home`}
                aria-current={homeActive ? "page" : undefined}
                className="shrink-0"
                onClick={() => {
                  onSectionChange("bots");
                  openHome();
                }}
              >
                <HomeIcon className="size-4" />
              </Button>
              {effectiveSection !== "bots" ? (
                <span className="px-1 text-xs font-medium text-sidebar-muted-foreground">
                  {effectiveSection === "tasks" ? gt`Tasks` : gt`Routines`}
                </span>
              ) : null}
              {effectiveSection === "bots" ? (
                <>
                  <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-lg border border-sidebar-border/70 bg-sidebar-control-surface px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground transition-colors motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
                    <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
                    <SidebarInput
                      nativeInput
                      type="search"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.currentTarget.value)}
                      placeholder={gt({ context: "search field placeholder" })`Search`}
                      aria-label={gt`Search bots`}
                      className="min-w-0 flex-1"
                    />
                    {searchQuery !== "" ? (
                      <Button
                        type="button"
                        size="icon-micro"
                        variant="ghost-muted"
                        className="shrink-0"
                        aria-label={gt`Clear bot search`}
                        onClick={() => setSearchQuery("")}
                      >
                        <XIcon className="size-3" />
                      </Button>
                    ) : null}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={gt`Create a bot`}
                    onClick={() => setCreating(true)}
                  >
                    <PlusIcon className="size-3.5" />
                  </Button>
                </>
              ) : null}
            </div>
          </SidebarGroup>
        </div>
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
              <SidebarGroup className="flex-1" role="presentation">
                {needingYou.length > 0 ? (
                  <div className="mb-2 border-b border-sidebar-border/60 pb-2">
                    <CollapsibleSectionHeader
                      expanded={needsYouExpanded}
                      onClick={() => setNeedsYouExpanded((value) => !value)}
                      accessory={
                        <span className="font-normal tabular-nums">{needingYou.length}</span>
                      }
                    >
                      {gt({ context: "bot sidebar section" })`Needs you`}
                    </CollapsibleSectionHeader>
                    {needsYouExpanded ? (
                      <ul className="flex flex-col gap-px">
                        {needingYou.map((bot) => renderRow(bot, false))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
                {bots.length === 0 && !rosterQuery.isPending && query === "" ? (
                  <div className="px-2 pt-1 pb-2">
                    <button
                      type="button"
                      onClick={() => setCreating(true)}
                      className="flex min-h-12 w-full cursor-pointer items-center gap-2 rounded-xl border border-dashed border-sidebar-border px-3 py-2 text-xs font-medium text-sidebar-muted-foreground transition-colors motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                    >
                      <PlusIcon className="-mx-0.5 size-3" />
                      <T>Create your first bot</T>
                    </button>
                  </div>
                ) : listedActive.length === 0 && listedArchived.length === 0 && query !== "" ? (
                  <p className="px-2 pt-1 text-2xs text-sidebar-muted-foreground">
                    {gt({ context: "bot sidebar search empty" })`No bots match.`}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-px">
                    {listedActive.map((bot) => renderRow(bot, false))}
                    {listedArchived.length > 0 ? (
                      <li className="mt-2 list-none border-t border-sidebar-border/60 pt-2">
                        <CollapsibleSectionHeader
                          expanded={archivedExpanded}
                          onClick={() => setArchivedExpanded((value) => !value)}
                          accessory={
                            <span className="font-normal tabular-nums">
                              {listedArchived.length}
                            </span>
                          }
                        >
                          {gt({ context: "sidebar section, archived bots" })`Archived`}
                        </CollapsibleSectionHeader>
                        {archivedExpanded ? (
                          <ul className="flex flex-col gap-px">
                            {listedArchived.map((bot) => renderRow(bot, true))}
                          </ul>
                        ) : null}
                      </li>
                    ) : null}
                  </ul>
                )}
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
