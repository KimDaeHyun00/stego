import type { Bot, BotId, BotTask } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import { botActivity, botRuntimeWaits, useBotsEnvironmentId, type BotActivity } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { BotAvatar } from "../bots/BotAvatar";
import { CreateBotDialog } from "../bots/CreateBotDialog";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";

export const SIDEBAR_BOTS_EXPANDED_KEY = "t3code:sidebar:bots-expanded";
const SIDEBAR_BOTS_PREVIEW_LIMIT = 5;

export type BotRowStatusKind = "approval" | "answer" | "working" | "idle";
type SidebarBotsFilter = "all" | "attention";

export function compactBotPreviewText(text: string | null | undefined): string | null {
  const compacted = text?.replace(/\s+/g, " ").trim() ?? "";
  return compacted === "" ? null : compacted;
}

export function classifyBotStatus(activity: BotActivity | undefined): BotRowStatusKind {
  const needsApproval =
    activity?.pending?.status === "awaiting_approval" ||
    activity?.pendingPermission === true ||
    activity?.needsApproval === true;
  if (needsApproval) return "approval";
  const answerNeeded =
    (activity?.pending ?? null) !== null || (activity?.standaloneWait ?? null) !== null;
  if (answerNeeded) return "answer";
  if (activity?.working === true) return "working";
  return "idle";
}

function statusSortRank(status: BotRowStatusKind): number {
  switch (status) {
    case "approval":
      return 0;
    case "answer":
      return 1;
    case "working":
      return 2;
    case "idle":
      return 3;
  }
}

function botLatestTimestamp(bot: Bot, activity: BotActivity | undefined): string {
  const latest = activity?.latest ?? null;
  return (
    latest?.completedAt ?? latest?.startedAt ?? latest?.createdAt ?? bot.updatedAt ?? bot.createdAt
  );
}

export function sortSidebarBots(
  bots: readonly Bot[],
  activityByBotId: ReadonlyMap<BotId, BotActivity>,
): readonly Bot[] {
  return bots.toSorted((left, right) => {
    const leftActivity = activityByBotId.get(left.id);
    const rightActivity = activityByBotId.get(right.id);
    const statusDiff =
      statusSortRank(classifyBotStatus(leftActivity)) -
      statusSortRank(classifyBotStatus(rightActivity));
    if (statusDiff !== 0) return statusDiff;
    const masterDiff = (left.role === "master" ? 0 : 1) - (right.role === "master" ? 0 : 1);
    if (masterDiff !== 0) return masterDiff;
    const timeDiff = botLatestTimestamp(right, rightActivity).localeCompare(
      botLatestTimestamp(left, leftActivity),
    );
    if (timeDiff !== 0) return timeDiff;
    return left.name.localeCompare(right.name);
  });
}

export function BotStatusDot({
  status,
  className,
}: {
  readonly status: BotRowStatusKind;
  readonly className?: string;
}) {
  if (status === "idle") return null;
  if (status === "approval") {
    return (
      <span
        aria-hidden="true"
        data-bot-status-dot="approval"
        className={cn(
          "relative flex size-2.5 shrink-0 items-center justify-center rounded-full bg-warning/20",
          className,
        )}
      >
        <span className="size-1.5 rounded-full bg-warning" />
      </span>
    );
  }
  if (status === "answer") {
    return (
      <span
        aria-hidden="true"
        data-bot-status-dot="answer"
        className={cn(
          "relative flex size-2.5 shrink-0 items-center justify-center rounded-full bg-info/20",
          className,
        )}
      >
        <span className="size-1.5 rounded-full bg-info" />
      </span>
    );
  }
  return (
    <span
      aria-hidden="true"
      data-bot-status-dot="working"
      className={cn("relative flex size-2.5 shrink-0 items-center justify-center", className)}
    >
      <span className="absolute inset-0 rounded-full bg-success/45 animate-status-ping motion-reduce:hidden" />
      <span className="relative size-1.5 rounded-full bg-success animate-status-pulse motion-reduce:animate-none" />
    </span>
  );
}

export function BotMasterBadge({ className }: { readonly className?: string }) {
  const gt = useGT();
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-sm border border-sidebar-border/80 bg-sidebar-foreground/5 px-1 py-0.5 text-3xs leading-none font-medium tracking-wide text-sidebar-muted-foreground dark:bg-sidebar-foreground/10",
        className,
      )}
    >
      {gt({ context: "bot sidebar master badge" })`Master`}
    </span>
  );
}

function SidebarBotCompactRow({
  bot,
  activity,
  onSelect,
}: {
  readonly bot: Bot;
  readonly activity: BotActivity | undefined;
  readonly onSelect: (botId: BotId) => void;
}) {
  const gt = useGT();
  const status = classifyBotStatus(activity);
  const statusText =
    status === "approval"
      ? gt({ context: "bot sidebar row status" })`Needs approval`
      : status === "answer"
        ? gt({ context: "bot sidebar row status" })`Answer needed`
        : status === "working"
          ? gt({ context: "bot sidebar row status" })`Working`
          : null;
  const latest = activity?.latest ?? null;
  const preview = compactBotPreviewText(
    latest?.replyExcerpt ?? latest?.outcomeDetail?.summary ?? latest?.prompt,
  );
  const secondaryText = statusText ?? preview ?? gt({ context: "bot sidebar row status" })`Idle`;
  const accessibleLabel = statusText !== null ? [bot.name, statusText].join(" · ") : bot.name;

  return (
    <li className="list-none">
      <button
        type="button"
        aria-label={accessibleLabel}
        data-sidebar-bot-row={bot.id}
        onClick={() => onSelect(bot.id)}
        className={cn(
          "flex w-full cursor-pointer items-center gap-2.5 overflow-hidden rounded-lg px-2 py-1.5 text-left outline-hidden transition-colors motion-reduce:transition-none",
          "hover:bg-sidebar-row-hover hover:text-sidebar-foreground active:bg-sidebar-row-active",
          "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        )}
      >
        <BotAvatar hue={bot.avatarHue} activity={activity} className="size-7 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-sm leading-4.5 font-medium text-sidebar-foreground">
              {bot.name}
            </span>
            {bot.role === "master" ? <BotMasterBadge /> : null}
            <BotStatusDot status={status} className="ml-auto" />
          </span>
          <span
            className={cn(
              "mt-0.5 block truncate text-xs leading-4",
              status === "approval"
                ? "font-medium text-warning-foreground"
                : status === "answer"
                  ? "font-medium text-info-foreground"
                  : status === "working"
                    ? "font-medium text-success-foreground"
                    : "text-muted-foreground",
            )}
          >
            {secondaryText}
          </span>
        </span>
      </button>
    </li>
  );
}

export function SidebarBotsSection() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const environmentId = useBotsEnvironmentId();
  const [expanded, setExpanded] = useLocalStorage(SIDEBAR_BOTS_EXPANDED_KEY, true, Schema.Boolean);
  const [filter, setFilter] = useState<SidebarBotsFilter>("all");
  const [creating, setCreating] = useState(false);

  const rosterQuery = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.botsLive({ environmentId, input: {} }),
  );
  const threadShells = useQuietThreadShells();

  if (environmentId === null || rosterQuery.data === null) {
    return null;
  }

  const bots = rosterQuery.data.bots;
  const tasks = rosterQuery.data.tasks;
  const activeBots = bots.filter((bot) => bot.archivedAt === null);

  const tasksByBotId = new Map<BotId, BotTask[]>();
  for (const task of tasks) {
    const list = tasksByBotId.get(task.botId);
    if (list) list.push(task);
    else tasksByBotId.set(task.botId, [task]);
  }
  const waits = botRuntimeWaits(threadShells, environmentId);
  const activityByBotId = new Map<BotId, BotActivity>(
    activeBots.map(
      (bot) => [bot.id, botActivity(tasksByBotId.get(bot.id) ?? [], waits, bot.id)] as const,
    ),
  );

  const sortedBots = sortSidebarBots(activeBots, activityByBotId);
  let urgentCount = 0;
  let workingCount = 0;
  const attentionBots: Bot[] = [];
  for (const bot of sortedBots) {
    const status = classifyBotStatus(activityByBotId.get(bot.id));
    if (status === "approval" || status === "answer") {
      urgentCount += 1;
      attentionBots.push(bot);
    } else if (status === "working") {
      workingCount += 1;
      attentionBots.push(bot);
    }
  }

  const filteredBots = filter === "attention" ? attentionBots : sortedBots;
  const visibleBots = filteredBots.slice(0, SIDEBAR_BOTS_PREVIEW_LIMIT);
  const hasOverflow = filteredBots.length > SIDEBAR_BOTS_PREVIEW_LIMIT;

  const openBot = (botId: BotId) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
        bot: botId,
      },
    });
  };

  const openAllBots = () => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      to: "/bots",
      search: {
        environment: environmentId,
      },
    });
  };

  return (
    <>
      <section
        aria-label={gt({ context: "sidebar mode" })`Bots`}
        data-sidebar-bots-section=""
        className={cn(
          "border-b border-sidebar-border/60",
          expanded ? "mb-2 pb-2" : "mb-1.5 pb-1.5",
        )}
      >
        <div className="flex h-7 items-center gap-1 px-1">
          <button
            type="button"
            aria-expanded={expanded}
            data-testid="sidebar-bots-toggle"
            onClick={() => setExpanded((value) => !value)}
            className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-xs font-medium text-sidebar-muted-foreground outline-hidden transition-colors motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronDownIcon
              aria-hidden="true"
              className={cn(
                "size-3 shrink-0 transition-transform motion-reduce:transition-none",
                !expanded && "-rotate-90",
              )}
            />
            <span className="truncate">{gt({ context: "sidebar mode" })`Bots`}</span>
            {urgentCount > 0 ? (
              <span
                data-testid="sidebar-bots-urgent-badge"
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center gap-1 rounded-full bg-warning/15 px-1.5 text-3xs leading-none font-semibold text-warning-foreground tabular-nums"
              >
                <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
                {urgentCount}
              </span>
            ) : null}
            {workingCount > 0 ? (
              <span
                data-testid="sidebar-bots-working-badge"
                className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center gap-1 rounded-full bg-success/15 px-1.5 text-3xs leading-none font-semibold text-success-foreground tabular-nums"
              >
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-success animate-status-pulse motion-reduce:animate-none"
                />
                {workingCount}
              </span>
            ) : null}
          </button>
          <SharedTooltipTrigger
            label={gt`Create a bot`}
            render={
              <button
                type="button"
                aria-label={gt`Create a bot`}
                data-testid="sidebar-bots-create"
                onClick={() => setCreating(true)}
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground outline-hidden transition-colors motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground active:bg-sidebar-row-active focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            <PlusIcon aria-hidden="true" className="size-3.5" />
          </SharedTooltipTrigger>
        </div>

        {expanded ? (
          <div className="mt-1 flex flex-col gap-1">
            {activeBots.length === 0 ? (
              <button
                type="button"
                data-testid="sidebar-bots-empty-create"
                onClick={() => setCreating(true)}
                className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg border border-dashed border-sidebar-border/80 px-2.5 text-left text-xs font-medium text-sidebar-muted-foreground outline-hidden transition-colors motion-reduce:transition-none hover:border-sidebar-foreground/25 hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <PlusIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="truncate">
                  <T>Create your first bot</T>
                </span>
              </button>
            ) : (
              <>
                <div
                  role="group"
                  aria-label={gt`Filter bots`}
                  className="mx-1 grid grid-cols-2 gap-0.5 rounded-lg bg-sidebar-foreground/5 p-0.5 dark:bg-sidebar-foreground/10"
                >
                  <button
                    type="button"
                    aria-pressed={filter === "all"}
                    data-testid="sidebar-bots-filter-all"
                    onClick={() => setFilter("all")}
                    className={cn(
                      "flex h-6 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-2xs font-medium outline-hidden transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      filter === "all"
                        ? "bg-sidebar text-sidebar-foreground shadow-2xs ring-1 ring-inset ring-sidebar-border/70 dark:bg-sidebar-row-active"
                        : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
                    )}
                  >
                    <span className="truncate">{gt({ context: "sidebar bots filter" })`All`}</span>
                    <span className="text-3xs text-sidebar-muted-foreground tabular-nums">
                      {sortedBots.length}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={filter === "attention"}
                    data-testid="sidebar-bots-filter-attention"
                    onClick={() => setFilter("attention")}
                    className={cn(
                      "flex h-6 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-2xs font-medium outline-hidden transition-colors motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      filter === "attention"
                        ? "bg-sidebar text-sidebar-foreground shadow-2xs ring-1 ring-inset ring-sidebar-border/70 dark:bg-sidebar-row-active"
                        : "text-sidebar-muted-foreground hover:text-sidebar-foreground",
                    )}
                  >
                    <span className="truncate">
                      {gt({ context: "sidebar bots filter" })`Attention`}
                    </span>
                    <span
                      className={cn(
                        "text-3xs tabular-nums",
                        urgentCount > 0
                          ? "font-semibold text-warning-foreground"
                          : workingCount > 0
                            ? "font-semibold text-success-foreground"
                            : "text-sidebar-muted-foreground",
                      )}
                    >
                      {attentionBots.length}
                    </span>
                  </button>
                </div>

                {visibleBots.length > 0 ? (
                  <ul className="flex flex-col gap-0.5">
                    {visibleBots.map((bot) => (
                      <SidebarBotCompactRow
                        key={bot.id}
                        bot={bot}
                        activity={activityByBotId.get(bot.id)}
                        onSelect={openBot}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="px-2 py-2 text-center text-2xs text-sidebar-muted-foreground">
                    <T>No bots need attention right now.</T>
                  </p>
                )}

                {hasOverflow ? (
                  <button
                    type="button"
                    data-testid="sidebar-bots-view-all"
                    onClick={openAllBots}
                    className="flex h-7 w-full cursor-pointer items-center justify-between rounded-md px-2 text-2xs font-medium text-sidebar-muted-foreground outline-hidden transition-colors motion-reduce:transition-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  >
                    <span className="truncate">
                      {gt`View all ${{ count: filteredBots.length }} bots`}
                    </span>
                    <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0" />
                  </button>
                ) : null}
              </>
            )}
          </div>
        ) : null}
      </section>

      {creating ? (
        <CreateBotDialog
          environmentId={environmentId}
          existingBots={bots}
          onCreated={(bot) => {
            setCreating(false);
            openBot(bot.id);
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
    </>
  );
}
