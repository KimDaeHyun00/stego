import type { Bot, BotId, BotTask } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CrownIcon, HomeIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { isElectron } from "~/env";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { botActivity, botRuntimeWaits, useBotsEnvironmentId, type BotActivity } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomValue } from "@effect/atom-react";
import { ModeSwitcher } from "../sidebar/ModeSwitcher";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SidebarContent, SidebarGroup, SidebarInput, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";
import { CreateBotDialog } from "./CreateBotDialog";

const BOTS_SIDEBAR_ARCHIVED_EXPANDED_KEY = "t3code:bot-sidebar:archived-expanded";
const BOTS_SIDEBAR_NEEDS_YOU_EXPANDED_KEY = "t3code:bot-sidebar:needs-you-expanded";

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
  const needsApproval = needsPlan || activity?.pendingPermission === true;
  const answerNeeded = !needsApproval && (activity?.pending ?? null) !== null;
  const masterSuffix =
    bot.role === "master" ? `, ${gt({ context: "bot sidebar master role" })`master`}` : "";
  const label =
    (archived
      ? gt`${{ bot: bot.name }} (archived)`
      : activity?.pendingPermission
        ? [bot.name, gt({ context: "bot sidebar row status" })`Needs approval`].join(" · ")
        : needsPlan
          ? gt`${{ bot: bot.name }} (needs plan approval)`
          : answerNeeded
            ? gt`${{ bot: bot.name }} (needs an answer)`
            : working
              ? gt`${{ bot: bot.name }} (working)`
              : bot.name) + masterSuffix;
  return (
    <li className="list-none">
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
          "flex h-10 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm outline-hidden ring-ring transition-colors motion-reduce:transition-none pointer-coarse:h-11",
          "hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset",
          "data-[active=true]:bg-sidebar-row-selected data-[active=true]:font-medium data-[active=true]:text-sidebar-foreground",
          archived && "opacity-55",
        )}
      >
        <BotAvatar hue={bot.avatarHue} activity={activity} still={archived} className="size-8" />
        <span className="min-w-0 flex-1 truncate">{bot.name}</span>
        {bot.role === "master" ? (
          <CrownIcon className="size-3 shrink-0 text-warning" aria-hidden />
        ) : null}
        {archived || !statusKnown ? null : (
          <>
            <span
              aria-hidden
              className={cn(
                "shrink-0 text-2xs",
                needsApproval
                  ? "text-warning"
                  : answerNeeded
                    ? "text-info"
                    : working
                      ? "text-stego-cobalt"
                      : "text-sidebar-muted-foreground/70",
              )}
            >
              {needsApproval
                ? gt({ context: "bot sidebar row status" })`Needs approval`
                : answerNeeded
                  ? gt({ context: "bot sidebar row status" })`Answer needed`
                  : working
                    ? gt({ context: "bot sidebar row status" })`Working`
                    : gt({ context: "bot sidebar row status" })`Idle`}
            </span>
            <span
              aria-hidden
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                needsApproval || answerNeeded
                  ? "bg-warning"
                  : working
                    ? "bg-stego-cobalt"
                    : "bg-sidebar-muted-foreground/40",
              )}
            />
          </>
        )}
      </button>
    </li>
  );
}

/**
 * The bot mode's sidebar: the roster is the whole world here, not a guest section inside the
 * thread list. "Needs you" is an attention view of that roster — bots waiting on an owner's
 * plan decision — while the full list underneath stays in stable order. Status comes from one
 * tasks query for the environment rather than one round trip per bot.
 */
export function BotSidebar() {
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
  const [searchQuery, setSearchQuery] = useState("");
  const rosterQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.botsLive({ environmentId, input: {} }),
  );

  const tasksByBotId = new Map<BotId, BotTask[]>();
  for (const task of rosterQuery.data?.tasks ?? []) {
    const list = tasksByBotId.get(task.botId);
    if (list) list.push(task);
    else tasksByBotId.set(task.botId, [task]);
  }
  const waits = botRuntimeWaits(useQuietThreadShells(), environmentId);
  const activityByBotId = new Map(
    [...tasksByBotId].map(([id, tasks]) => [id, botActivity(tasks, waits)] as const),
  );

  const query = searchQuery.trim().toLowerCase();
  const matchesSearch = (bot: Bot) => query === "" || bot.name.toLowerCase().includes(query);

  const bots = rosterQuery.data?.bots ?? [];
  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const archivedBots = bots.filter((bot) => bot.archivedAt !== null);
  const needingYou = activeBots.filter(
    (bot) => matchesSearch(bot) && (activityByBotId.get(bot.id)?.pending ?? null) !== null,
  );
  // The master fronts its team: the roster reads coordinator first, then every teammate.
  const listedActive = activeBots
    .filter(matchesSearch)
    .toSorted((a, b) => (a.role === "master" ? 0 : 1) - (b.role === "master" ? 0 : 1));
  const listedArchived = archivedBots.filter(matchesSearch);

  const homeActive =
    useLocation({
      select: (location) => location.pathname === "/bots" && location.search.bot === undefined,
    }) && searchQuery === "";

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

  const renderRow = (bot: Bot, archived: boolean, linkPendingTask = false) => {
    const pendingTask = linkPendingTask ? activityByBotId.get(bot.id)?.pending : null;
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
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        className="min-h-full"
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <div className="flex flex-col gap-1.5">
              <ModeSwitcher active="bots" />
              <div className="flex items-center gap-1">
                <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">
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
              </div>
            </div>
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          <ul className="mb-1 flex flex-col gap-px">
            <li className="list-none">
              <button
                type="button"
                data-active={homeActive || undefined}
                aria-label={gt({ context: "bot sidebar home row" })`Bots home`}
                onClick={openHome}
                className={cn(
                  "flex h-10 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm outline-hidden ring-ring transition-colors motion-reduce:transition-none pointer-coarse:h-11",
                  "hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset",
                  "data-[active=true]:bg-sidebar-row-selected data-[active=true]:font-medium data-[active=true]:text-sidebar-foreground",
                )}
              >
                <span className="flex size-8 items-center justify-center" aria-hidden>
                  <HomeIcon className="size-4 text-(--sidebar-icon-color)" />
                </span>
                <span className="min-w-0 flex-1 truncate">
                  {gt({ context: "bot sidebar home row" })`Home`}
                </span>
              </button>
            </li>
          </ul>
          {needingYou.length > 0 ? (
            <div className="mb-2">
              <CollapsibleSectionHeader
                expanded={needsYouExpanded}
                onClick={() => setNeedsYouExpanded((value) => !value)}
                accessory={<span className="font-normal tabular-nums">{needingYou.length}</span>}
              >
                {gt({ context: "bot sidebar section" })`Needs you`}
              </CollapsibleSectionHeader>
              {needsYouExpanded ? (
                <ul className="flex flex-col gap-px">
                  {needingYou.map((bot) => renderRow(bot, false, true))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {bots.length === 0 && !rosterQuery.isPending && query === "" ? (
            <div className="px-2 pt-1 pb-2">
              <button
                type="button"
                onClick={() => setCreating(true)}
                className="flex w-full cursor-pointer items-center gap-1.5 rounded-md border border-dashed border-sidebar-border px-2.5 py-1.5 text-2xs font-medium text-sidebar-muted-foreground transition-colors motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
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
                <li className="list-none">
                  <CollapsibleSectionHeader
                    expanded={archivedExpanded}
                    onClick={() => setArchivedExpanded((value) => !value)}
                    accessory={
                      <span className="font-normal tabular-nums">{listedArchived.length}</span>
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
      <SidebarChromeFooter />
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
