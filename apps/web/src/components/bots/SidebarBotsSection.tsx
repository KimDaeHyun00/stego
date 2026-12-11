import type { Bot, BotId, EnvironmentId } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { useLocation, useNavigate } from "@tanstack/react-router";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { botIsWorking, botNeedsApproval } from "~/state/bots";
import { useBotsEnvironmentId } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { Button } from "../ui/button";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { BotAvatar } from "./BotAvatar";
import { CreateBotDialog } from "./CreateBotDialog";

const BOTS_SECTION_EXPANDED_KEY = "t3code:sidebar:bots-expanded";
const BOTS_ARCHIVED_EXPANDED_KEY = "t3code:sidebar:bots-archived-expanded";

function botRowTarget(botId: BotId) {
  return { to: "/bots", search: { bot: botId } } as const;
}

function useRouteBotId(): BotId | null {
  return useLocation({
    select: (location) =>
      location.pathname === "/bots" && typeof location.search.bot === "string"
        ? (location.search.bot as BotId)
        : null,
  });
}

function BotStatusDot({
  working,
  needsApproval,
}: {
  readonly working: boolean;
  readonly needsApproval: boolean;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        needsApproval
          ? "bg-warning"
          : working
            ? "bg-stego-cobalt"
            : "bg-sidebar-muted-foreground/40",
      )}
    />
  );
}

function SidebarBotRow({
  bot,
  environmentId,
  archived,
  isRouteActive,
  onActivate,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly archived: boolean;
  readonly isRouteActive: boolean;
  readonly onActivate: (botId: BotId) => void;
}) {
  const gt = useGT();
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.botTasks({ environmentId, input: { botId: bot.id } }),
  );
  const working = tasksQuery.data !== null && botIsWorking(tasksQuery.data.tasks);
  const needsApproval = tasksQuery.data !== null && botNeedsApproval(tasksQuery.data.tasks);
  const label = archived
    ? gt`${{ bot: bot.name }} (archived)`
    : needsApproval
      ? gt`${{ bot: bot.name }} (needs plan approval)`
      : working
        ? gt`${{ bot: bot.name }} (working)`
        : bot.name;
  return (
    <li className="list-none">
      <button
        type="button"
        data-active={isRouteActive || undefined}
        aria-label={label}
        onClick={() => onActivate(bot.id)}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-sm outline-hidden ring-ring transition-colors",
          "hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset",
          "data-[active=true]:bg-sidebar-row-selected data-[active=true]:font-medium data-[active=true]:text-sidebar-foreground",
          archived && "opacity-55",
        )}
      >
        <BotAvatar bot={bot} className="size-5" textClassName="text-3xs" />
        <span className="min-w-0 flex-1 truncate">{bot.name}</span>
        {archived ? null : <BotStatusDot working={working} needsApproval={needsApproval} />}
      </button>
    </li>
  );
}

/**
 * The roster of bots on the environment the app treats as home. Kept out of the thread list's
 * ordering and drag logic on purpose: bots are teammates, not conversations.
 */
export function SidebarBotsSection() {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = useBotsEnvironmentId();
  const routeBotId = useRouteBotId();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [expanded, setExpanded] = useLocalStorage(BOTS_SECTION_EXPANDED_KEY, true, Schema.Boolean);
  const [archivedExpanded, setArchivedExpanded] = useLocalStorage(
    BOTS_ARCHIVED_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [creating, setCreating] = useState(false);
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.botsList({ environmentId, input: {} }),
  );
  const bots = query.data?.bots ?? [];
  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const archivedBots = bots.filter((bot) => bot.archivedAt !== null);

  const activate = (botId: BotId) => {
    if (isMobile) setOpenMobile(false);
    void navigate(botRowTarget(botId));
  };

  if (environmentId === null) return null;

  return (
    <SidebarGroup data-testid="sidebar-bots-section" role="presentation">
      <div className="mx-0.5 flex h-8 items-center">
        <div className="min-w-0 flex-1">
          <CollapsibleSectionHeader
            expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            accessory={<span className="font-normal tabular-nums">{activeBots.length}</span>}
          >
            {gt({ context: "sidebar section" })`Bots`}
          </CollapsibleSectionHeader>
        </div>
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={gt`Create a bot`}
              onClick={() => setCreating(true)}
            />
          }
          label={gt`Create a bot`}
        >
          <PlusIcon className="size-3.5" />
        </SharedTooltipTrigger>
      </div>
      {expanded ? (
        bots.length === 0 && !query.isPending ? (
          <div className="px-2 pt-1 pb-2">
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="flex w-full cursor-pointer items-center gap-1.5 rounded-md border border-dashed border-sidebar-border px-2.5 py-1.5 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
            >
              <PlusIcon className="-mx-0.5 size-3" />
              <T>Create your first bot</T>
            </button>
          </div>
        ) : (
          <ul className="flex flex-col gap-px">
            {activeBots.map((bot) => (
              <SidebarBotRow
                key={bot.id}
                bot={bot}
                environmentId={environmentId}
                archived={false}
                isRouteActive={routeBotId === bot.id}
                onActivate={activate}
              />
            ))}
            {archivedBots.length > 0 ? (
              <li className="list-none">
                <CollapsibleSectionHeader
                  expanded={archivedExpanded}
                  onClick={() => setArchivedExpanded((value) => !value)}
                  accessory={
                    <span className="font-normal tabular-nums">{archivedBots.length}</span>
                  }
                >
                  {gt({ context: "sidebar section, archived bots" })`Archived`}
                </CollapsibleSectionHeader>
                {archivedExpanded ? (
                  <ul className="flex flex-col gap-px">
                    {archivedBots.map((bot) => (
                      <SidebarBotRow
                        key={bot.id}
                        bot={bot}
                        environmentId={environmentId}
                        archived
                        isRouteActive={routeBotId === bot.id}
                        onActivate={activate}
                      />
                    ))}
                  </ul>
                ) : null}
              </li>
            ) : null}
          </ul>
        )
      ) : null}
      {creating ? (
        <CreateBotDialog
          environmentId={environmentId}
          existingNames={bots.map((bot) => bot.name)}
          onCreated={(bot) => {
            setCreating(false);
            activate(bot.id);
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </SidebarGroup>
  );
}
