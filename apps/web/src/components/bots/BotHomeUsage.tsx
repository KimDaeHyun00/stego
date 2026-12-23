import { isAtomCommandInterrupted } from "@stego-dev/client-runtime/state/runtime";
import type { Bot, BotId, BotUsageBoardResult, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatElapsedSeconds } from "../chat/AgentElapsed";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";

function formatBoardCost(cost: number): string {
  if (cost === 0) return "$0.00";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  if (cost < 1) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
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
export function BotHomeUsage({
  environmentId,
  botsById,
  activeBotIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly activeBotIds: ReadonlySet<BotId>;
}) {
  const gt = useGT();
  const m = useMessages();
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
    <section className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2 px-2">
        <h2 className="text-xs leading-5 font-medium text-muted-foreground">
          <T>Burn, last 14 days</T>
        </h2>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground tabular-nums">
          {formatBoardCost(totalCost)}
          {hasUnrated ? "+" : ""} · {formatBoardTokens(totalTokens)} {gt`tokens`} ·{" "}
          {formatElapsedSeconds(totalWallMs / 1000, m)}
        </span>
      </div>
      <div className="glass-panel rounded-xl px-4 py-2">
        {/* Without a cost on any day there is nothing to compare. */}
        <div
          role="img"
          aria-label={gt`Daily cost over the last 14 days`}
          hidden={maxCost === 0}
          className="mt-2 mb-1 flex h-14 items-end gap-0.75"
        >
          {board.days.map((day, index) => {
            // h-14 is 56px; a resting bar keeps 2px so the timeline never reads as missing.
            const height = day.costUsd === 0 ? 2 : Math.max(4, (day.costUsd / maxCost) * 56);
            const unpricedActivity =
              day.costUsd === 0 && (day.unratedTurnCount > 0 || day.unreportedTurnCount > 0);
            return (
              <div key={day.day} className="group relative flex h-full flex-1 items-end">
                <div
                  className={cn(
                    "w-full origin-bottom rounded-sm transition-[scale,background-color] duration-500 ease-drawer starting:scale-y-0 motion-reduce:transition-none",
                    day.costUsd > 0
                      ? day.unratedTurnCount > 0
                        ? "bg-primary/45"
                        : "bg-primary/80 group-hover:bg-primary"
                      : unpricedActivity
                        ? "bg-primary/25"
                        : "bg-foreground/10",
                  )}
                  style={{
                    height: `${Math.round(height)}px`,
                    transitionDelay: `${index * 25}ms, 0ms`,
                  }}
                />
              </div>
            );
          })}
        </div>
        <ul className="flex flex-col">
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
                  {formatElapsedSeconds(row.wallMs / 1000, m)}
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
          <p className="mt-1 mb-2 text-2xs leading-4 text-muted-foreground/80">
            <T>+ marks burn with no rate for its model; the real cost is higher.</T>
          </p>
        ) : null}
      </div>
    </section>
  );
}
