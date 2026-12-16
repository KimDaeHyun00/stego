import type { BotUsageSummary } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";

import { SettingsGroup } from "../settings/SettingsGroup";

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

/**
 * The bot's own meter, read off the orchestration projection. Token fields stay separated
 * because providers bill input, cached input, and output at different rates — merging them into
 * one big number would look simpler and mean less.
 */
export function BotUsagePage({
  usage,
  botName,
}: {
  readonly usage: BotUsageSummary | null;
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
    </div>
  );
}
