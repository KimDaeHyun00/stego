import type { BotId, BotUsageBoardDay, BotUsageBoardResult } from "@stego-dev/contracts";

import { niceScale } from "../usage/niceScale";

export type BotUsageMetric = "cost" | "tokens" | "time";

export type BotUsageFigures = Omit<BotUsageBoardDay, "day" | "taskCount">;

const NAMED_BOTS = 5;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export interface BotUsageRow {
  /** Null for everybody without a row of their own. */
  readonly botId: BotId | null;
  readonly total: BotUsageFigures;
  readonly byDay: ReadonlyMap<string, BotUsageFigures>;
}

export interface BotUsageChart {
  readonly days: readonly BotUsageBoardDay[];
  readonly total: BotUsageFigures;
  readonly rows: readonly BotUsageRow[];
  /** An older server does not split its days by bot: bars stay whole, rows keep their totals. */
  readonly split: boolean;
}

export function usageAmount(figures: BotUsageFigures, metric: BotUsageMetric): number {
  if (metric === "cost") return figures.costUsd;
  return metric === "tokens" ? figures.inputTokens + figures.outputTokens : figures.wallMs;
}

/** Whether part of the usage is unknown, so the real figure is higher. */
export function usagePartial(figures: BotUsageFigures, metric: BotUsageMetric): boolean {
  if (metric === "time") return false;
  return figures.unreportedTurnCount + (metric === "cost" ? figures.unratedTurnCount : 0) > 0;
}

function plus(parts: readonly BotUsageFigures[]): BotUsageFigures {
  const add = (figure: keyof BotUsageFigures) => parts.reduce((sum, part) => sum + part[figure], 0);
  return {
    costUsd: add("costUsd"),
    unratedTurnCount: add("unratedTurnCount"),
    inputTokens: add("inputTokens"),
    outputTokens: add("outputTokens"),
    unreportedTurnCount: add("unreportedTurnCount"),
    wallMs: add("wallMs"),
  };
}

/** Header, bars and rows from the same days, so they always add up. */
export function buildBotUsageChart(
  board: BotUsageBoardResult,
  team: ReadonlySet<BotId>,
  period: number,
  metric: BotUsageMetric,
): BotUsageChart {
  const days = board.days.slice(-period);
  const split = board.bots.every((bot) => bot.days.length > 0);
  const bots = board.bots.map((bot): BotUsageRow => {
    const byDay = new Map(bot.days.map((day) => [day.day, day]));
    const own = days.flatMap((day) => byDay.get(day.day) ?? []);
    return { botId: bot.botId, byDay, total: split ? plus(own) : bot };
  });
  const named = bots
    .filter((bot) => bot.botId !== null && team.has(bot.botId))
    .toSorted(
      (a, b) =>
        usageAmount(b.total, metric) - usageAmount(a.total, metric) ||
        usageAmount(b.total, "tokens") - usageAmount(a.total, "tokens"),
    )
    .slice(0, NAMED_BOTS);
  // The sixth bot and up, and whoever was archived or deleted since.
  const others = bots.filter((bot) => !named.includes(bot));
  if (others.length > 0) {
    named.push({
      botId: null,
      total: plus(others.map((bot) => bot.total)),
      byDay: new Map(
        days.map((day) => [day.day, plus(others.flatMap((bot) => bot.byDay.get(day.day) ?? []))]),
      ),
    });
  }
  return { days, total: plus(days), rows: named, split };
}

/** What a row used on a day, or in the whole period without one. */
export function rowFigures(
  chart: BotUsageChart,
  row: BotUsageRow,
  day: string | null,
): BotUsageFigures {
  return day === null || !chart.split ? row.total : (row.byDay.get(day) ?? plus([]));
}

/** Whose share of a day is how large, in the order of the rows. */
export function dayShares(chart: BotUsageChart, day: BotUsageBoardDay, metric: BotUsageMetric) {
  const whole = usageAmount(day, metric);
  if (whole === 0) return [];
  if (!chart.split) return [{ botId: null, percent: 100 }];
  return chart.rows
    .map((row) => ({
      botId: row.botId,
      percent: (usageAmount(rowFigures(chart, row, day.day), metric) / whole) * 100,
    }))
    .filter((share) => share.percent > 0);
}

/** Three or four round values from zero to at least the peak. Time counts in hours from one hour up. */
export function usageAxis(peak: number, metric: BotUsageMetric) {
  if (metric === "cost") return niceScale(peak, 3, 0.01);
  if (metric === "tokens") return niceScale(peak, 3, 1);
  const unit = peak < HOUR_MS ? MINUTE_MS : HOUR_MS;
  const { max, ticks } = niceScale(peak / unit, 3, unit === HOUR_MS ? 0.5 : 1);
  return { max: max * unit, ticks: ticks.map((tick) => tick * unit) };
}
