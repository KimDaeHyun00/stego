import type { BotId, BotTask } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useHiddenNavigationEntries } from "~/hooks/useHiddenNavigationEntries";
import { cn } from "~/lib/utils";
import { botActivity, botRuntimeWaits, useBotsEnvironmentId } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useBotSwarmSignals } from "~/state/liveSwarms";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { SlidingHighlight } from "../SlidingHighlight";
import { classifyBotStatus } from "../bots/BotStatus.logic";
import { StegoMark } from "../StegoMark";
import { UsageRail } from "../usage/UsageRail";
import { useSidebar } from "../ui/sidebar";
import { useWorkRecordEnvironments } from "../workRecord/useWorkRecordEnvironment";
import { AgentInboxRail } from "./AgentInboxRail";
import { NavigationRailTooltipButton } from "./AgentInboxRailPrimitives";
import { RailIcon } from "./RailIcon";
import { useNavigateToBots, useNavigateToMainApp, usePageInView } from "./mainAppLocation";
import { useSidebarNavigationLabels } from "./sidebarNavigation";

export const GLOBAL_NAVIGATION_RAIL_WIDTH_PX = 48;
export const GLOBAL_NAVIGATION_RAIL_WIDTH = "calc(48px + env(safe-area-inset-left))";

export type BotSidebarSection = "bots" | "tasks" | "routines";

type BotRailStatus = "approval" | "answer" | "working";

export function GlobalNavigationRail({
  botSection,
  tasksAvailable,
  reserveNativeControls = false,
  onBotSectionChange,
}: {
  readonly botSection: BotSidebarSection;
  readonly tasksAvailable: boolean;
  readonly reserveNativeControls?: boolean;
  readonly onBotSectionChange: (section: BotSidebarSection) => void;
}) {
  const gt = useGT();
  const location = usePageInView((page) => page);
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const navigateToBots = useNavigateToBots();
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const usageEntryVisible = !hiddenEntries.includes("usage");
  const keepsWorkRecord = useWorkRecordEnvironments().length > 0;
  const workRecordEntryVisible = keepsWorkRecord && !hiddenEntries.includes("workRecord");
  const navigationLabels = useSidebarNavigationLabels();
  const botsEnvironmentId = useBotsEnvironmentId();
  const botsQuery = useEnvironmentQuery(
    botsEnvironmentId === null
      ? null
      : serverEnvironment.botsLive({ environmentId: botsEnvironmentId, input: {} }),
  );
  const threadShells = useQuietThreadShells();
  const swarms = useBotSwarmSignals(botsEnvironmentId);
  let botRailStatus: BotRailStatus | null = null;
  if (botsEnvironmentId !== null && botsQuery.data !== null) {
    const tasksByBotId = new Map<BotId, BotTask[]>();
    for (const task of botsQuery.data.tasks) {
      const list = tasksByBotId.get(task.botId);
      if (list) list.push(task);
      else tasksByBotId.set(task.botId, [task]);
    }
    const waits = botRuntimeWaits(threadShells, botsEnvironmentId);
    for (const bot of botsQuery.data.bots) {
      if (bot.archivedAt !== null) continue;
      const status = classifyBotStatus(
        botActivity(
          tasksByBotId.get(bot.id) ?? [],
          waits,
          bot.id,
          swarms.get(bot.id),
          botsQuery.data.suggestions,
        ),
      );
      if (status === "approval") {
        botRailStatus = "approval";
        break;
      }
      if (status === "answer" || status === "stuck") {
        botRailStatus = "answer";
      } else if (status === "working" && botRailStatus === null) {
        botRailStatus = "working";
      }
    }
  }
  const botsLocationSearch = location.search as {
    readonly environment?: unknown;
    readonly bot?: unknown;
    readonly task?: unknown;
    readonly create?: unknown;
    readonly settings?: unknown;
    readonly chart?: unknown;
  };
  const inBotsWorld = location.pathname === "/bots";
  const tasksActive = inBotsWorld && botSection === "tasks";
  const routinesActive = inBotsWorld && botSection === "routines";
  const botsActive = inBotsWorld && !tasksActive && !routinesActive;
  const activeEntry = inBotsWorld ? botSection : "code";

  const revealSecondarySidebar = () => {
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
  };

  const openHome = () => {
    if (isMobile) setOpenMobile(false);
    if (location.pathname !== "/") void navigate({ to: "/" });
  };

  const openCode = () => {
    revealSecondarySidebar();
    if (inBotsWorld) void navigateToMainApp();
  };

  const openBots = () => {
    onBotSectionChange("bots");
    revealSecondarySidebar();
    if (!inBotsWorld) {
      void navigateToBots();
      return;
    }
    const environment =
      typeof botsLocationSearch.environment === "string"
        ? { environment: botsLocationSearch.environment }
        : {};
    // Pressed again while the bots are already in front, it goes back to everyone's home.
    if (botsActive) {
      if (botsLocationSearch.bot !== undefined || botsLocationSearch.chart === true)
        void navigate({ to: "/bots", search: environment });
      return;
    }
    void navigate({
      to: "/bots",
      search: {
        ...environment,
        ...(typeof botsLocationSearch.bot === "string" ? { bot: botsLocationSearch.bot } : {}),
        ...(typeof botsLocationSearch.task === "string" ? { task: botsLocationSearch.task } : {}),
        ...(botsLocationSearch.create === true ? { create: true } : {}),
        ...(botsLocationSearch.settings === true ? { settings: true } : {}),
        ...(botsLocationSearch.chart === true ? { chart: true } : {}),
      },
    });
  };

  const openTasks = () => {
    onBotSectionChange("tasks");
    revealSecondarySidebar();
    if (!inBotsWorld) void navigateToBots();
  };

  const openRoutines = () => {
    onBotSectionChange("routines");
    revealSecondarySidebar();
    if (!inBotsWorld) void navigateToBots();
  };

  // Each of these opens a window over the page in view, so the marker stays on that page.
  const openWindow = (to: "/work-record" | "/usage" | "/marketplace" | "/settings") => () => {
    if (isMobile) setOpenMobile(false);
    void navigate({ to });
  };

  const homeButton = (
    <NavigationRailTooltipButton label={gt`Stego home`} onClick={openHome}>
      <StegoMark className="size-5" />
    </NavigationRailTooltipButton>
  );
  const usageRailSlot = usageEntryVisible ? <UsageRail /> : null;

  return (
    <nav
      aria-label={gt({ context: "sidebar mode switcher" })`App area`}
      className="drag-region relative z-10 flex h-dvh shrink-0 flex-col items-center overflow-y-auto overscroll-contain border-r border-sidebar-border/70 bg-sidebar-control-surface pl-safe pt-safe text-sidebar-foreground surface-grain [-ms-overflow-style:none] [scrollbar-width:none] max-md:z-[47] [&::-webkit-scrollbar]:hidden"
      style={{ width: GLOBAL_NAVIGATION_RAIL_WIDTH }}
      data-global-navigation-rail=""
    >
      <SlidingHighlight
        activeKey={activeEntry}
        layoutKey={`${tasksAvailable}:${workRecordEntryVisible}:${usageEntryVisible}:${reserveNativeControls}`}
        fit="card"
        className="segmented-thumb -z-10 rounded-xl border-0"
      />
      <div className="flex h-[var(--workspace-topbar-height)] w-full shrink-0 items-center justify-center">
        {reserveNativeControls ? null : homeButton}
      </div>
      <div className="flex flex-col items-center gap-1 pt-1.5">
        {reserveNativeControls ? homeButton : null}
        <AgentInboxRail />
        <NavigationRailTooltipButton
          active={!inBotsWorld}
          highlightKey="code"
          label={navigationLabels.code}
          onClick={openCode}
        >
          <RailIcon name="code" />
        </NavigationRailTooltipButton>
        <NavigationRailTooltipButton
          active={botsActive}
          highlightKey="bots"
          label={navigationLabels.bots}
          onClick={openBots}
        >
          <span className="relative flex" data-bot-rail-status={botRailStatus ?? undefined}>
            <RailIcon name="bots" live={botRailStatus === "working"} />
            {botRailStatus === "approval" || botRailStatus === "answer" ? (
              // The light on its antenna, instead of one more dot beside it.
              <span
                key={botRailStatus}
                aria-hidden="true"
                className={cn(
                  "absolute -top-px left-1.75 size-1.5 rounded-full transition-[scale] duration-400 ease-spring-pop starting:scale-0 motion-reduce:transition-none",
                  botRailStatus === "approval" ? "bg-warning" : "bg-info",
                )}
              />
            ) : null}
          </span>
        </NavigationRailTooltipButton>
        {tasksAvailable ? (
          <>
            <NavigationRailTooltipButton
              active={tasksActive}
              highlightKey="tasks"
              label={navigationLabels.tasks}
              onClick={openTasks}
            >
              <RailIcon name="tasks" />
            </NavigationRailTooltipButton>
            <NavigationRailTooltipButton
              active={routinesActive}
              highlightKey="routines"
              label={navigationLabels.routines}
              onClick={openRoutines}
            >
              <RailIcon name="routines" />
            </NavigationRailTooltipButton>
          </>
        ) : null}
        {workRecordEntryVisible ? (
          <NavigationRailTooltipButton
            opensDialog
            label={navigationLabels.workRecord}
            onClick={openWindow("/work-record")}
          >
            <RailIcon name="workRecord" />
          </NavigationRailTooltipButton>
        ) : null}
        {usageEntryVisible ? (
          <NavigationRailTooltipButton
            opensDialog
            label={navigationLabels.usage}
            onClick={openWindow("/usage")}
          >
            <RailIcon name="usage" />
          </NavigationRailTooltipButton>
        ) : null}
      </div>
      <div
        className="mt-auto flex w-full flex-col items-center gap-1 pt-2"
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        {usageRailSlot}
        <NavigationRailTooltipButton
          opensDialog
          label={navigationLabels.marketplace}
          onClick={openWindow("/marketplace")}
        >
          <RailIcon name="marketplace" />
        </NavigationRailTooltipButton>
        <NavigationRailTooltipButton
          opensDialog
          label={navigationLabels.settings}
          onClick={openWindow("/settings")}
        >
          <RailIcon name="settings" />
        </NavigationRailTooltipButton>
      </div>
    </nav>
  );
}
