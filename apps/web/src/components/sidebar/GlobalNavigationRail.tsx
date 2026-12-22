import type { BotId, BotTask } from "@stego-dev/contracts";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BotIcon,
  CalendarClockIcon,
  ChartNoAxesColumnIcon,
  CodeXmlIcon,
  ListTodoIcon,
  SettingsIcon,
  StoreIcon,
} from "lucide-react";
import { useHiddenNavigationEntries } from "~/hooks/useHiddenNavigationEntries";
import { botActivity, botRuntimeWaits, useBotsEnvironmentId } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { StegoMark } from "../StegoMark";
import { UsageRail } from "../usage/UsageRail";
import { useSidebar } from "../ui/sidebar";
import { AgentInboxRail } from "./AgentInboxRail";
import { NavigationRailTooltipButton } from "./AgentInboxRailPrimitives";
import { useNavigateToBots, useNavigateToMainApp } from "./mainAppLocation";
import { classifyBotStatus } from "./SidebarBotsSection";
import { sidebarNavigationAreaForPathname, useSidebarNavigationLabels } from "./sidebarNavigation";

export const GLOBAL_NAVIGATION_RAIL_WIDTH_PX = 48;
export const GLOBAL_NAVIGATION_RAIL_WIDTH = "calc(48px + env(safe-area-inset-left))";

export type BotSidebarSection = "bots" | "tasks" | "routines";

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
  const location = useLocation();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const navigateToBots = useNavigateToBots();
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const [hiddenEntries] = useHiddenNavigationEntries();
  const usageEntryVisible = !hiddenEntries.includes("usage");
  const navigationLabels = useSidebarNavigationLabels();
  const botsEnvironmentId = useBotsEnvironmentId();
  const botsQuery = useEnvironmentQuery(
    botsEnvironmentId === null
      ? null
      : serverEnvironment.botsLive({ environmentId: botsEnvironmentId, input: {} }),
  );
  const threadShells = useQuietThreadShells();
  let botRailStatus: "approval" | "answer" | "working" | null = null;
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
      const status = classifyBotStatus(botActivity(tasksByBotId.get(bot.id) ?? [], waits, bot.id));
      if (status === "approval") {
        botRailStatus = "approval";
        break;
      }
      if (status === "answer") {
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
  };
  const inBotsWorld = location.pathname === "/bots";
  const navigationArea = sidebarNavigationAreaForPathname(location.pathname);
  const usageActive = navigationArea === "usage";
  const marketplaceActive = navigationArea === "marketplace";
  const settingsActive = navigationArea === "settings";
  const tasksActive = inBotsWorld && botSection === "tasks";
  const routinesActive = inBotsWorld && botSection === "routines";
  const botsActive = inBotsWorld && !tasksActive && !routinesActive;
  const codeActive = !inBotsWorld && !usageActive && !marketplaceActive && !settingsActive;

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
    if (!codeActive) void navigateToMainApp();
  };

  const openBots = () => {
    onBotSectionChange("bots");
    revealSecondarySidebar();
    if (botsActive) return;
    if (!inBotsWorld) {
      void navigateToBots();
      return;
    }
    void navigate({
      to: "/bots",
      search: {
        ...(typeof botsLocationSearch.environment === "string"
          ? { environment: botsLocationSearch.environment }
          : {}),
        ...(typeof botsLocationSearch.bot === "string" ? { bot: botsLocationSearch.bot } : {}),
        ...(typeof botsLocationSearch.task === "string" ? { task: botsLocationSearch.task } : {}),
        ...(botsLocationSearch.create === true ? { create: true } : {}),
        ...(botsLocationSearch.settings === true ? { settings: true } : {}),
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

  const openUsage = () => {
    if (isMobile) setOpenMobile(false);
    if (!usageActive) void navigate({ to: "/usage" });
  };

  const openMarketplace = () => {
    if (isMobile) setOpenMobile(false);
    if (!marketplaceActive) void navigate({ to: "/marketplace" });
  };

  const openSettings = () => {
    if (isMobile) setOpenMobile(false);
    if (!settingsActive) void navigate({ to: "/settings" });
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
      <div className="flex h-[var(--workspace-topbar-height)] w-full shrink-0 items-center justify-center border-b border-sidebar-border/70">
        {reserveNativeControls ? null : homeButton}
      </div>
      <div className="flex flex-col items-center gap-2 pt-2">
        {reserveNativeControls ? homeButton : null}
        <AgentInboxRail />
        <NavigationRailTooltipButton
          active={codeActive}
          label={navigationLabels.code}
          onClick={openCode}
        >
          <CodeXmlIcon aria-hidden className="size-[1.125rem]" />
        </NavigationRailTooltipButton>
        <NavigationRailTooltipButton
          active={botsActive}
          label={navigationLabels.bots}
          onClick={openBots}
        >
          <span className="relative flex size-[1.125rem] items-center justify-center">
            <BotIcon aria-hidden className="size-[1.125rem]" />
            {botRailStatus === "approval" ? (
              <span
                aria-hidden="true"
                data-bot-rail-status="approval"
                className="absolute -top-1 -right-1 size-2 rounded-full bg-warning ring-2 ring-sidebar-control-surface"
              />
            ) : botRailStatus === "answer" ? (
              <span
                aria-hidden="true"
                data-bot-rail-status="answer"
                className="absolute -top-1 -right-1 size-2 rounded-full bg-info ring-2 ring-sidebar-control-surface"
              />
            ) : botRailStatus === "working" ? (
              <span
                aria-hidden="true"
                data-bot-rail-status="working"
                className="absolute -top-1 -right-1 flex size-2 items-center justify-center"
              >
                <span className="absolute inset-0 rounded-full bg-success/55 animate-status-ping motion-reduce:hidden" />
                <span className="relative size-2 rounded-full bg-success ring-2 ring-sidebar-control-surface" />
              </span>
            ) : null}
          </span>
        </NavigationRailTooltipButton>
        {tasksAvailable ? (
          <>
            <NavigationRailTooltipButton
              active={tasksActive}
              label={navigationLabels.tasks}
              onClick={openTasks}
            >
              <ListTodoIcon aria-hidden className="size-[1.125rem]" />
            </NavigationRailTooltipButton>
            <NavigationRailTooltipButton
              active={routinesActive}
              label={navigationLabels.routines}
              onClick={openRoutines}
            >
              <CalendarClockIcon aria-hidden className="size-[1.125rem]" />
            </NavigationRailTooltipButton>
          </>
        ) : null}
        {usageEntryVisible ? (
          <NavigationRailTooltipButton
            active={usageActive}
            label={navigationLabels.usage}
            onClick={openUsage}
          >
            <ChartNoAxesColumnIcon aria-hidden className="size-[1.125rem]" />
          </NavigationRailTooltipButton>
        ) : null}
      </div>
      <div
        className="mt-auto flex w-full flex-col items-center gap-2 border-t border-sidebar-border/70 pt-2"
        style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
      >
        {usageRailSlot}
        <NavigationRailTooltipButton
          active={marketplaceActive}
          label={navigationLabels.marketplace}
          onClick={openMarketplace}
        >
          <StoreIcon aria-hidden className="size-[1.125rem]" />
        </NavigationRailTooltipButton>
        <NavigationRailTooltipButton
          active={settingsActive}
          label={navigationLabels.settings}
          onClick={openSettings}
        >
          <SettingsIcon aria-hidden className="size-[1.125rem]" />
        </NavigationRailTooltipButton>
      </div>
    </nav>
  );
}
