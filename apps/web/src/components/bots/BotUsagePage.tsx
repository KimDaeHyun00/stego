import type { BotTaskUsage, BotUsageSummary } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";

import { cn } from "~/lib/utils";
import { SettingsGroup } from "../settings/SettingsGroup";

/** Money this small reads badly in fixed notation: under a cent needs more digits to mean anything. */
function formatCostUsd(cost: number): string {
  if (cost === 0) return "$0.00";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  if (cost < 1) return `$${cost.toFixed(3)}`;
  return `$${cost.toFixed(2)}`;
}

/** Wall clock the way a person reads it: 45s, 3m 12s, 1h 2m — no zero-padding theatre. */
function formatWallMs(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`;
}

function formatTokens(tokens: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(tokens);
}

/** Compact magnitude for the settings root row, where one glance has to be enough. */
export function formatTokensCompact(tokens: number): string {
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(tokens);
}

function UsageRow({
  label,
  value,
  detail,
}: {
  readonly label: React.ReactNode;
  readonly value: string;
  readonly detail?: string | undefined;
}) {
  return (
    <div className="flex items-baseline gap-3 px-3 py-2.5">
      <span className="min-w-0 flex-1 text-sm text-foreground">{label}</span>
      <span className="shrink-0 text-sm font-medium text-foreground tabular-nums">{value}</span>
      {detail !== undefined ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{detail}</span>
      ) : null}
    </div>
  );
}

function PeriodSection({
  title,
  totals,
}: {
  readonly title: React.ReactNode;
  readonly totals: BotUsageSummary["today"];
}) {
  return (
    <section>
      <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">{title}</h3>
      <SettingsGroup>
        <UsageRow
          label={<T>Input tokens</T>}
          value={formatTokens(totals.inputTokens)}
          detail={
            totals.cachedInputTokens > 0
              ? `${formatTokens(totals.cachedInputTokens)} cached`
              : undefined
          }
        />
        <UsageRow
          label={<T>Output tokens</T>}
          value={formatTokens(totals.outputTokens)}
          detail={
            totals.reasoningTokens > 0
              ? `${formatTokens(totals.reasoningTokens)} reasoning`
              : undefined
          }
        />
        <UsageRow label={<T>Turns</T>} value={formatTokens(totals.turnCount)} />
      </SettingsGroup>
    </section>
  );
}

function totalTokens(task: BotTaskUsage): number | null {
  if (task.inputTokens === null && task.outputTokens === null) return null;
  return (task.inputTokens ?? 0) + (task.outputTokens ?? 0);
}

function TaskUsageRow({ task }: { readonly task: BotTaskUsage }) {
  const gt = useGT();
  const tokens = totalTokens(task);
  const running = task.completedAt === null;
  return (
    <div className="flex min-w-0 items-baseline gap-3 px-3 py-2.5">
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{task.prompt}</span>
      <span
        className={cn(
          "shrink-0 text-sm font-medium tabular-nums",
          task.costUsd === null ? "text-muted-foreground/50" : "text-foreground",
        )}
      >
        {task.costUsd === null ? "" : formatCostUsd(task.costUsd)}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {tokens === null ? "" : formatTokensCompact(tokens)}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {running
          ? gt({ context: "bot task still running" })`running`
          : task.wallMs === null
            ? ""
            : formatWallMs(task.wallMs)}
      </span>
    </div>
  );
}

/**
 * The bot's own meter, read off the orchestration projection. Token fields stay separated
 * because providers bill input, cached input, and output at different rates — merging them into
 * one big number would look simpler and mean less.
 */
export function BotUsagePage({
  usage,
  tasks,
  botName,
}: {
  readonly usage: BotUsageSummary | null;
  readonly tasks: readonly BotTaskUsage[];
  readonly botName: string;
}) {
  const gt = useGT();
  if (usage === null) {
    return (
      <div className="flex-1 overflow-y-auto px-4 py-4">
        <p className="text-sm text-muted-foreground">
          <T>Counting the bot's turns…</T>
        </p>
      </div>
    );
  }
  return (
    <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
      <p className="text-xs leading-relaxed text-muted-foreground">
        {gt`Every turn ${{ bot: botName }} ran, counted in the ${usage.timeZone} time zone. Cached tokens are repeat context the provider did not read again.`}
      </p>
      {usage.allTime.unreportedTurnCount > 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {gt`${usage.allTime.unreportedTurnCount} turns never reported their usage, so the token counts below miss them.`}
        </p>
      ) : null}
      {usage.allTime.turnCount === 0 ? (
        <div className="flex flex-col items-center gap-1.5 py-10 text-center">
          <p className="text-sm font-medium text-foreground">
            <T>No turns yet</T>
          </p>
          <p className="max-w-56 text-xs leading-relaxed text-muted-foreground">
            <T>Usage appears here once the bot finishes its first turn.</T>
          </p>
        </div>
      ) : (
        <>
          <PeriodSection title={<T>Today</T>} totals={usage.today} />
          <PeriodSection title={<T>Last 7 days</T>} totals={usage.last7Days} />
          <PeriodSection title={<T>All time</T>} totals={usage.allTime} />
        </>
      )}
      {tasks.length > 0 ? (
        <section>
          <h3 className="mb-1.5 px-1 text-xs font-medium text-muted-foreground">
            <T>Per task</T>
          </h3>
          <div className="mb-1.5 flex items-baseline gap-3 px-3 text-2xs text-muted-foreground/80">
            <span className="min-w-0 flex-1" />
            <span className="shrink-0">
              <T context="per-task column header">cost</T>
            </span>
            <span className="shrink-0">
              <T context="per-task column header">tokens</T>
            </span>
            <span className="shrink-0">
              <T context="per-task column header">time</T>
            </span>
          </div>
          <SettingsGroup>
            {tasks.map((task) => (
              <TaskUsageRow key={task.taskId} task={task} />
            ))}
          </SettingsGroup>
        </section>
      ) : null}
    </div>
  );
}
