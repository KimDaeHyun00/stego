import type { BotUsageTotals } from "@stego-dev/contracts";

/** One projection turn's usage slice, as SQL reads it off the payload. */
export interface BotUsageTurnRow {
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  /** completed_at with started_at as backup; the bucket the turn counts toward. */
  readonly happenedAt: string | null;
}

/**
 * Folds the SQL slice into a turn row. Null input/output means the provider reported nothing for
 * that direction — the distinction decides whether a turn counts as unreported, so the fold must
 * preserve it: zero is a measurement, null is the absence of one.
 */
export function foldSqlUsageRow(row: {
  readonly input_tokens: number | null;
  readonly cached_input: number | null;
  readonly output_tokens: number | null;
  readonly reasoning: number | null;
  readonly other_input: number | null;
  readonly other_output: number | null;
  readonly happened_at: string | null;
}): BotUsageTurnRow {
  return {
    inputTokens:
      row.input_tokens === null && row.other_input === null
        ? null
        : (row.input_tokens ?? 0) + (row.other_input ?? 0),
    cachedInputTokens: row.cached_input,
    outputTokens:
      row.output_tokens === null && row.other_output === null
        ? null
        : (row.output_tokens ?? 0) + (row.other_output ?? 0),
    reasoningTokens: row.reasoning,
    happenedAt: row.happened_at,
  };
}

const emptyTotals = (): {
  -readonly [K in keyof BotUsageTotals]: number;
} => ({
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  turnCount: 0,
  unreportedTurnCount: 0,
});

// en-CA yields ISO-ordered year/month/day in the requested zone, matching the usage scan.
export function makeDayString(timeZone: string): (ms: number) => string {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" });
  } catch {
    format = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", dateStyle: "short" });
  }
  return (ms) => format.format(ms);
}

/**
 * Folds projection turns into today/last-7-days/all-time buckets. Day edges follow the client's
 * own zone because that is the wall the owner reads the numbers against; 12-hour steps cannot
 * skip a calendar day, so the rolling window stays exact across DST transitions.
 */
export function summarizeBotUsage(
  rows: readonly BotUsageTurnRow[],
  timeZone: string,
  nowMs: number,
): {
  readonly today: BotUsageTotals;
  readonly last7Days: BotUsageTotals;
  readonly allTime: BotUsageTotals;
} {
  const dayString = makeDayString(timeZone);
  const todayString = dayString(nowMs);
  const window = new Set<string>();
  for (let step = 0, ms = nowMs; step < 7; ms -= 12 * 3_600_000) {
    const day = dayString(ms);
    if (!window.has(day)) {
      window.add(day);
      step += 1;
    }
    if (ms < nowMs - 9 * 24 * 3_600_000) break;
  }

  const today = emptyTotals();
  const last7Days = emptyTotals();
  const allTime = emptyTotals();
  const add = (bucket: { -readonly [K in keyof BotUsageTotals]: number }, row: BotUsageTurnRow) => {
    bucket.inputTokens += row.inputTokens ?? 0;
    bucket.cachedInputTokens += row.cachedInputTokens ?? 0;
    bucket.outputTokens += row.outputTokens ?? 0;
    bucket.reasoningTokens += row.reasoningTokens ?? 0;
    bucket.turnCount += 1;
    if (row.inputTokens === null && row.outputTokens === null) bucket.unreportedTurnCount += 1;
  };

  for (const row of rows) {
    add(allTime, row);
    if (row.happenedAt === null) continue;
    const ms = Date.parse(row.happenedAt);
    if (!Number.isFinite(ms)) continue;
    const day = dayString(ms);
    if (day === todayString) add(today, row);
    if (window.has(day)) add(last7Days, row);
  }
  return { today, last7Days, allTime };
}
