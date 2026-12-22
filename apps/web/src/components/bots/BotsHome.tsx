import type {
  Bot,
  BotId,
  BotSuggestion,
  BotTask,
  BotUsageBoardResult,
  EnvironmentId,
} from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ArrowUpIcon, ChevronDownIcon, CircleCheckIcon, XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentIdentificationMode } from "~/hooks/useSettings";
import {
  botRuntimeWaits,
  botStandaloneScanShells,
  isBotShellActive,
  pendingBotRequests,
  type BotWaitShell,
} from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { isAtomCommandInterrupted } from "@stego-dev/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { StegoMark } from "../StegoMark";
import { StegoHorizon } from "../StegoHorizon";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Spinner } from "../ui/spinner";
import { BotAvatar } from "./BotAvatar";
import { readLastBotId, rememberLastBotId } from "./BotsPage";

// "Needs you" mirrors botActivity exactly: the canonical pendingBotRequests set — shared by
// the sidebar, palette, notifications and conversation — plus live turns parked on user input,
// which the sidebar reads off the thread shells. The home must not invent a second truth.
function taskParkedOnUser(
  task: BotTask,
  waits: ReadonlyMap<BotWaitShell["id"], BotWaitShell>,
): boolean {
  if (task.status !== "active" && task.status !== "planning") return false;
  if (task.threadId === null) return false;
  const wait = waits.get(task.threadId);
  return wait !== undefined && wait.botId === task.botId;
}

function homeTaskGroups(
  tasks: readonly BotTask[],
  activeBotIds: ReadonlySet<BotId>,
  waits: ReadonlyMap<BotWaitShell["id"], BotWaitShell>,
) {
  const own = tasks.filter((task) => activeBotIds.has(task.botId));
  const needing = new Set(pendingBotRequests(own).map((task) => task.id));
  const needsYou = own.filter((task) => needing.has(task.id) || taskParkedOnUser(task, waits));
  const needingIds = new Set(needsYou.map((task) => task.id));
  return {
    needsYou,
    inProgress: own.filter(
      (task) =>
        (task.status === "active" || task.status === "planning") && !needingIds.has(task.id),
    ),
    queued: own.filter((task) => task.status === "queued"),
  };
}

function HomeTaskRow({
  task,
  bot,
  statusLabel,
  attention,
  onOpen,
}: {
  readonly task: BotTask;
  readonly bot: Bot;
  readonly statusLabel: string;
  readonly attention: boolean;
  readonly onOpen: (task: BotTask) => void;
}) {
  return (
    <li className="list-none">
      <button
        type="button"
        onClick={() => onOpen(task)}
        className="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-left outline-hidden ring-ring transition-colors motion-reduce:transition-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset active:bg-muted"
      >
        <BotAvatar hue={bot.avatarHue} still className="size-8" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {bot.name}
            </span>
            <span
              className={cn(
                "max-w-32 shrink-0 truncate text-xs",
                attention
                  ? task.status === "awaiting_approval"
                    ? "font-medium text-warning-foreground"
                    : "font-medium text-info-foreground"
                  : "sr-only",
              )}
            >
              {statusLabel}
            </span>
          </span>
          <span className="mt-0.5 line-clamp-2 break-words text-sm leading-5 text-foreground/80">
            {task.prompt}
          </span>
        </span>
      </button>
    </li>
  );
}

function HomeTaskSection({
  title,
  tasks,
  botsById,
  statusLabel,
  attention = false,
  onOpen,
}: {
  readonly title: string;
  readonly tasks: readonly BotTask[];
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly statusLabel: (task: BotTask) => string;
  readonly attention?: boolean;
  readonly onOpen: (task: BotTask) => void;
}) {
  if (tasks.length === 0) return null;
  const ordered = tasks.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <section className="flex flex-col gap-2 border-t border-border/70 pt-4">
      <div className="flex items-baseline gap-2 px-2">
        <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
        <span className="text-xs text-muted-foreground/70 tabular-nums">{tasks.length}</span>
      </div>
      <ul className="flex flex-col divide-y divide-border/60">
        {ordered.flatMap((task) => {
          const bot = botsById.get(task.botId);
          if (bot === undefined) return [];
          return [
            <HomeTaskRow
              key={task.id}
              task={task}
              bot={bot}
              statusLabel={statusLabel(task)}
              attention={attention}
              onOpen={onOpen}
            />,
          ];
        })}
      </ul>
    </section>
  );
}

function HomeScanSection({
  title,
  scans,
  botsById,
  statusLabel,
  attention = false,
  onOpenBot,
}: {
  readonly title: string;
  readonly scans: readonly BotWaitShell[];
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly statusLabel: (shell: BotWaitShell) => string;
  readonly attention?: boolean;
  readonly onOpenBot: (botId: BotId) => void;
}) {
  const gt = useGT();
  if (scans.length === 0) return null;
  return (
    <section className="flex flex-col gap-2 border-t border-border/70 pt-4">
      <div className="flex items-baseline gap-2 px-2">
        <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
        <span className="text-xs text-muted-foreground/70 tabular-nums">{scans.length}</span>
      </div>
      <ul className="flex flex-col divide-y divide-border/60">
        {scans.flatMap((shell) => {
          const bot = shell.botId == null ? undefined : botsById.get(shell.botId);
          if (bot === undefined) return [];
          return [
            <li key={shell.id} className="list-none">
              <button
                type="button"
                onClick={() => onOpenBot(bot.id)}
                className="flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-left outline-hidden ring-ring transition-colors motion-reduce:transition-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset active:bg-muted"
              >
                <BotAvatar hue={bot.avatarHue} still className="size-8" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                      {bot.name}
                    </span>
                    <span
                      className={cn(
                        "max-w-36 shrink-0 truncate text-xs",
                        attention
                          ? shell.hasPendingApprovals
                            ? "font-medium text-warning-foreground"
                            : "font-medium text-info-foreground"
                          : "sr-only",
                      )}
                    >
                      {statusLabel(shell)}
                    </span>
                  </span>
                  <span className="mt-0.5 line-clamp-2 break-words text-sm leading-5 text-foreground/80">
                    {shell.title || gt`Look around scan`}
                  </span>
                </span>
              </button>
            </li>,
          ];
        })}
      </ul>
    </section>
  );
}

/**
 * What the bots found while looking around, newest first. Starting one hands the suggested ask
 * to its bot as a real task; dismissing tells the bot never to propose it again in any wording.
 */
function HomeSuggestionsSection({
  environmentId,
  suggestions,
  botsById,
  activeBotIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly suggestions: readonly BotSuggestion[];
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly activeBotIds: ReadonlySet<BotId>;
}) {
  const gt = useGT();
  const startSuggestion = useAtomCommand(serverEnvironment.startBotSuggestion, {
    label: "bots home start suggestion",
    reportFailure: false,
  });
  const dismissSuggestion = useAtomCommand(serverEnvironment.dismissBotSuggestion, {
    label: "bots home dismiss suggestion",
    reportFailure: false,
  });
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());

  const open = suggestions
    .filter((suggestion) => suggestion.status === "pending" && activeBotIds.has(suggestion.botId))
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5);
  if (open.length === 0) return null;

  const act = async (suggestion: BotSuggestion, action: "start" | "dismiss") => {
    if (pendingIds.has(suggestion.id)) return;
    setPendingIds((ids) => new Set(ids).add(suggestion.id));
    const command = action === "start" ? startSuggestion : dismissSuggestion;
    const result = await command({
      environmentId,
      input: { id: suggestion.id },
    }).finally(() => {
      setPendingIds((ids) => {
        const next = new Set(ids);
        next.delete(suggestion.id);
        return next;
      });
    });
    if (result._tag !== "Success") {
      toastManager.add({
        type: "error",
        title:
          action === "start"
            ? gt`Could not start the suggestion.`
            : gt`Could not dismiss the suggestion.`,
      });
    }
  };

  return (
    <section className="flex flex-col gap-2 border-t border-border/70 pt-4">
      <div className="flex items-baseline gap-2 px-2">
        <h2 className="text-xs font-medium text-muted-foreground">
          <T>Up next</T>
        </h2>
        <span className="text-xs text-muted-foreground/70 tabular-nums">{open.length}</span>
      </div>
      <ul className="flex flex-col divide-y divide-border/60">
        {open.flatMap((suggestion) => {
          const bot = botsById.get(suggestion.botId);
          if (bot === undefined) return [];
          const busy = pendingIds.has(suggestion.id);
          return [
            <li key={suggestion.id} className="list-none">
              <div
                aria-busy={busy}
                className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl px-2 py-3 transition-colors motion-reduce:transition-none hover:bg-muted/60"
              >
                <BotAvatar hue={bot.avatarHue} still className="mt-0.5 size-8" />
                <div className="min-w-36 flex-1 sm:min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{bot.name}</p>
                  <p className="mt-0.5 line-clamp-2 break-words text-sm leading-5 text-foreground/85">
                    {suggestion.title}
                  </p>
                  <p className="mt-0.5 line-clamp-2 break-words text-xs leading-5 text-muted-foreground">
                    {suggestion.why}
                  </p>
                  {/* Start sends this text as the owner, and a scan wrote it from project files. */}
                  <details className="text-xs leading-5 text-muted-foreground">
                    <summary className="w-fit cursor-pointer rounded-sm py-3 outline-hidden ring-ring hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset sm:py-0">
                      <T>Instruction</T>
                    </summary>
                    <p className="mt-1 max-h-56 overflow-y-auto rounded-md bg-muted/50 px-3 py-2 whitespace-pre-wrap wrap-anywhere text-foreground/85">
                      {suggestion.ask}
                    </p>
                  </details>
                </div>
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => void act(suggestion, "start")}
                  >
                    <T>Start</T>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-sm"
                    disabled={busy}
                    aria-label={gt`Dismiss the suggestion`}
                    onClick={() => void act(suggestion, "dismiss")}
                  >
                    <XIcon className="size-3.5" aria-hidden />
                  </Button>
                </div>
              </div>
            </li>,
          ];
        })}
      </ul>
    </section>
  );
}

function formatBoardCost(cost: number): string {
  if (cost === 0) return "$0.00";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  if (cost < 1) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
}

function formatBoardWall(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`;
}

function formatBoardTokens(tokens: number): string {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(
    tokens,
  );
}

/**
 * The cross-bot burn timeline: a 14-day cost chart over a per-bot ranking. Cost honesty follows
 * the server — a day with unrated turns is marked rather than silently underpriced, and a bot
 * whose cost cannot be known at all says so instead of reading as free.
 */
function HomeBurnSection({
  environmentId,
  botsById,
  activeBotIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly activeBotIds: ReadonlySet<BotId>;
}) {
  const gt = useGT();
  const [board, setBoard] = useState<BotUsageBoardResult | null>(null);
  const readBoard = useAtomCommand(serverEnvironment.botUsageBoard, {
    label: "bots home usage board",
    reportFailure: false,
  });

  const loadBoard = useEffectEvent(() => {
    let cancelled = false;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    void readBoard({ environmentId, input: { timeZone } }).then((result) => {
      if (cancelled) return;
      if (result._tag !== "Success") {
        if (!isAtomCommandInterrupted(result as never)) {
          toastManager.add({ type: "error", title: gt`Could not read the bots' usage.` });
        }
        return;
      }
      setBoard(result.value);
    });
    return () => {
      cancelled = true;
    };
  });

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- the board is a point-in-time count read once per home visit; there is no live channel for it, so the read is a fetch, not a subscription
  useEffect(() => loadBoard(), []);

  if (board === null) return null;
  const rows = board.bots.filter((bot) => activeBotIds.has(bot.botId));
  const maxCost = Math.max(...board.days.map((day) => day.costUsd), 0);
  const totalCost = rows.reduce((sum, bot) => sum + bot.costUsd, 0);
  const totalTokens = rows.reduce((sum, bot) => sum + bot.inputTokens + bot.outputTokens, 0);
  const totalWallMs = rows.reduce((sum, bot) => sum + bot.wallMs, 0);
  const hasUnrated = rows.some((bot) => bot.unratedTurnCount > 0);
  if (rows.length === 0 && totalTokens === 0) return null;

  return (
    <section className="flex flex-col gap-2 border-t border-border/70 pt-4">
      <div className="flex items-baseline gap-2 px-2">
        <h2 className="text-xs font-medium text-muted-foreground">
          <T>Burn, last 14 days</T>
        </h2>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatBoardCost(totalCost)}
          {hasUnrated ? "+" : ""} · {formatBoardTokens(totalTokens)} {gt`tokens`} ·{" "}
          {formatBoardWall(totalWallMs)}
        </span>
      </div>
      <div className="rounded-xl border border-border/70 bg-card px-4 py-4">
        <div
          role="img"
          aria-label={gt`Daily cost over the last 14 days`}
          className="flex h-14 items-end gap-0.75"
        >
          {board.days.map((day) => {
            // h-14 is 56px; a resting bar keeps 2px so the timeline never reads as missing.
            const height = day.costUsd === 0 ? 2 : Math.max(4, (day.costUsd / maxCost) * 56);
            const unpricedActivity =
              day.costUsd === 0 && (day.unratedTurnCount > 0 || day.unreportedTurnCount > 0);
            return (
              <div key={day.day} className="group relative flex h-full flex-1 items-end">
                <div
                  className={cn(
                    "w-full rounded-sm",
                    day.costUsd > 0
                      ? day.unratedTurnCount > 0
                        ? "bg-primary/45"
                        : "bg-primary/80 group-hover:bg-primary"
                      : unpricedActivity
                        ? "bg-primary/25"
                        : "bg-foreground/10",
                  )}
                  style={{ height: `${Math.round(height)}px` }}
                />
              </div>
            );
          })}
        </div>
        <ul className="mt-1 flex flex-col">
          {rows.slice(0, 5).map((row) => {
            const bot = botsById.get(row.botId);
            if (bot === undefined) return null;
            return (
              <li key={row.botId} className="flex items-baseline gap-2.5 py-1.5">
                <BotAvatar hue={bot.avatarHue} still className="size-4 self-center" />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{bot.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {formatBoardTokens(row.inputTokens + row.outputTokens)} {gt`tokens`}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {formatBoardWall(row.wallMs)}
                </span>
                <span className="w-16 shrink-0 text-right text-sm font-medium text-foreground tabular-nums">
                  {formatBoardCost(row.costUsd)}
                  {row.unratedTurnCount > 0 ? "+" : ""}
                </span>
              </li>
            );
          })}
        </ul>
        {hasUnrated ? (
          <p className="mt-1 text-2xs leading-4 text-muted-foreground/80">
            <T>+ marks burn with no rate for its model; the real cost is higher.</T>
          </p>
        ) : null}
      </div>
    </section>
  );
}

/**
 * The bots mode landing: one place to hand work to any bot and to scan everything the team is
 * holding, in the spirit of OpenBot's task home. The URL owns navigation — a home address simply
 * has no bot, and rows deep-link into the owning bot's conversation.
 */
export function BotsHome({
  environmentId,
  bots,
  tasks,
  suggestions,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly Bot[];
  readonly tasks: readonly BotTask[];
  readonly suggestions: readonly BotSuggestion[];
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const showDefaultHorizon = useEnvironmentIdentificationMode() === "artwork";
  const activeBots = bots.filter((bot) => bot.archivedAt === null);
  const botsById = new Map(bots.map((bot) => [bot.id, bot] as const));
  const activeBotIds = new Set(activeBots.map((bot) => bot.id));

  const [pickedBotId, setPickedBotId] = useState<BotId | null>(() => {
    const remembered = readLastBotId(environmentId);
    return (
      activeBots.find((bot) => bot.id === remembered)?.id ??
      activeBots.find((bot) => bot.role === "master")?.id ??
      activeBots[0]?.id ??
      null
    );
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const enqueueTask = useAtomCommand(serverEnvironment.enqueueBotTask, {
    label: "bots home enqueue",
    reportFailure: false,
  });
  const canEnqueue = useAtomValue(serverEnvironment.enqueueBotTask.permissionAtom(environmentId));

  const pickedBot =
    pickedBotId === null ? undefined : activeBots.find((bot) => bot.id === pickedBotId);
  const pickerBots = activeBots.toSorted(
    (a, b) => (a.role === "master" ? 0 : 1) - (b.role === "master" ? 0 : 1),
  );

  const send = async () => {
    const prompt = draft.trim();
    if (prompt === "" || pickedBot === undefined || sending) return;
    setSending(true);
    const result = await enqueueTask({
      environmentId,
      input: { botId: pickedBot.id, prompt, kind: "task" },
    }).finally(() => {
      setSending(false);
    });
    if (result._tag === "Success") {
      setDraft("");
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not hand the work to ${{ bot: pickedBot.name }}.`,
      });
    }
  };

  const openTask = (task: BotTask) => {
    void navigate({
      to: "/bots",
      search: { environment: environmentId, bot: task.botId, task: task.id },
    });
  };
  const openBot = (botId: BotId) => {
    void navigate({
      to: "/bots",
      search: { environment: environmentId, bot: botId },
    });
  };

  const shells = useQuietThreadShells();
  const waits = botRuntimeWaits(shells, environmentId);
  const groups = homeTaskGroups(tasks, activeBotIds, waits);
  const standaloneScans = botStandaloneScanShells(shells, tasks, environmentId, {
    includeInactive: false,
  }).filter((shell) => shell.botId != null && activeBotIds.has(shell.botId));
  const waitingStandaloneScans = standaloneScans.filter(
    (shell) => shell.hasPendingApprovals || shell.hasPendingUserInput,
  );
  const activeStandaloneScans = standaloneScans.filter(
    (shell) => isBotShellActive(shell) && !shell.hasPendingApprovals && !shell.hasPendingUserInput,
  );
  const hasPendingSuggestions = suggestions.some(
    (suggestion) => suggestion.status === "pending" && activeBotIds.has(suggestion.botId),
  );
  const inputDisabled = !canEnqueue || pickedBot === undefined || sending;

  return (
    <div
      data-bots-home=""
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-background scrollbar-gutter-both max-md:pt-(--workspace-topbar-height)"
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-6 sm:px-8 sm:py-10">
        <header
          className={cn(
            "flex flex-col gap-2",
            showDefaultHorizon
              ? "relative min-h-36 justify-end overflow-hidden rounded-3xl border border-border/70 bg-card px-4 py-5 sm:min-h-[200px] sm:px-6"
              : "border-b border-border/70 pb-6",
          )}
        >
          {showDefaultHorizon ? (
            <div className="pointer-events-none absolute inset-0 max-sm:bottom-auto max-sm:aspect-[4/1] max-sm:[-webkit-mask-image:linear-gradient(to_bottom,black_0%,black_62%,transparent_100%)] max-sm:[mask-image:linear-gradient(to_bottom,black_0%,black_62%,transparent_100%)]">
              <StegoHorizon variant="banner" />
            </div>
          ) : null}
          <div
            className={cn(
              "relative z-10 flex flex-col gap-2",
              showDefaultHorizon && "sm:max-w-[58%]",
            )}
          >
            <div className="flex items-center gap-2">
              <StegoMark className="size-5 shrink-0 text-muted-foreground" />
              <h1 className="text-xl font-semibold tracking-tight text-foreground sm:text-2xl">
                <T>Bots</T>
              </h1>
            </div>
            <p className="max-w-xl break-keep text-sm leading-6 text-foreground/85">
              <T>
                Bots are named teammates you hand work to. Each one runs its tasks one at a time, in
                the order you send them.
              </T>
            </p>
          </div>
        </header>

        <form
          aria-busy={sending}
          className="flex flex-wrap items-center gap-2 rounded-2xl border border-border/70 bg-card p-2 shadow-composer focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring dark:shadow-composer-dark"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <Menu open={pickerOpen} onOpenChange={setPickerOpen}>
            <MenuTrigger
              render={
                <button
                  type="button"
                  disabled={activeBots.length === 0}
                  aria-label={pickerOpen ? gt`Close the bot picker` : gt`Choose the bot to assign`}
                  className="flex h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-xl bg-muted/60 px-2 text-sm font-medium text-foreground outline-hidden ring-ring transition-colors motion-reduce:transition-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset disabled:cursor-not-allowed disabled:opacity-60 sm:h-10 sm:w-auto sm:max-w-44"
                />
              }
            >
              {pickedBot !== undefined ? (
                <BotAvatar hue={pickedBot.avatarHue} className="size-5" />
              ) : null}
              <span className="min-w-0 flex-1 truncate">{pickedBot?.name ?? gt`No bot`}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            </MenuTrigger>
            <MenuPopup align="start" className="w-64">
              {pickerBots.map((bot) => (
                <MenuItem
                  key={bot.id}
                  closeOnClick
                  onClick={() => {
                    setPickedBotId(bot.id);
                    rememberLastBotId(environmentId, bot.id);
                    setPickerOpen(false);
                  }}
                  aria-current={bot.id === pickedBotId ? true : undefined}
                >
                  <BotAvatar hue={bot.avatarHue} still className="size-5" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-foreground">
                      {bot.name}
                    </span>
                    <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                      {bot.purpose}
                    </span>
                  </span>
                  {bot.id === pickedBotId ? (
                    <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />
                  ) : null}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
          <input
            type="text"
            value={draft}
            disabled={inputDisabled}
            onChange={(event) => setDraft(event.currentTarget.value)}
            placeholder={gt`What should happen?`}
            aria-label={gt`Describe the work to assign`}
            className="h-11 min-w-0 flex-1 bg-transparent px-1 text-base text-foreground outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60 sm:h-10 sm:text-sm"
          />
          <Button
            type="submit"
            size="icon-xl"
            disabled={inputDisabled || draft.trim() === ""}
            aria-label={gt`Assign the work`}
            className="shrink-0"
          >
            {sending ? <Spinner size="md" /> : <ArrowUpIcon className="size-4" aria-hidden />}
          </Button>
        </form>

        <div className="flex flex-col gap-6">
          <HomeTaskSection
            title={gt`Needs you`}
            tasks={groups.needsYou}
            botsById={botsById}
            statusLabel={(task) =>
              task.status === "awaiting_approval" ? gt`Waiting on approval` : gt`Answer needed`
            }
            attention
            onOpen={openTask}
          />
          <HomeScanSection
            title={gt`Look around needs you`}
            scans={waitingStandaloneScans}
            botsById={botsById}
            statusLabel={(shell) =>
              shell.hasPendingApprovals ? gt`Waiting on approval` : gt`Answer needed`
            }
            attention
            onOpenBot={openBot}
          />
          <HomeSuggestionsSection
            environmentId={environmentId}
            suggestions={suggestions}
            botsById={botsById}
            activeBotIds={activeBotIds}
          />
          <HomeTaskSection
            title={gt`In progress`}
            tasks={groups.inProgress}
            botsById={botsById}
            statusLabel={() => gt`Working`}
            onOpen={openTask}
          />
          <HomeScanSection
            title={gt`Scanning`}
            scans={activeStandaloneScans}
            botsById={botsById}
            statusLabel={() => gt`Working`}
            onOpenBot={openBot}
          />
          <HomeTaskSection
            title={gt`Queued`}
            tasks={groups.queued}
            botsById={botsById}
            statusLabel={() => gt`In line`}
            onOpen={openTask}
          />
          {activeBots.length === 0 ? (
            <p className="border-t border-border/70 pt-4 text-xs leading-5 text-muted-foreground">
              <T>No active bots. Unarchive one or create a new bot to assign work.</T>
            </p>
          ) : groups.needsYou.length === 0 &&
            groups.inProgress.length === 0 &&
            groups.queued.length === 0 &&
            waitingStandaloneScans.length === 0 &&
            activeStandaloneScans.length === 0 &&
            !hasPendingSuggestions ? (
            <p className="flex items-center gap-2 border-t border-border/70 pt-4 text-xs text-muted-foreground/80">
              <CircleCheckIcon className="size-3.5" aria-hidden />
              <T>Nothing in flight. Assign something above.</T>
            </p>
          ) : null}
          <HomeBurnSection
            environmentId={environmentId}
            botsById={botsById}
            activeBotIds={activeBotIds}
          />
        </div>
      </div>
    </div>
  );
}
