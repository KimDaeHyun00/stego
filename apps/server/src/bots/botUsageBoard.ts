import type { BotId, BotUsageBoardBot, BotUsageBoardDay } from "@stego-dev/contracts";

import { makeDayString } from "./botUsage.ts";
import { lookupRate, priceUsageWithCacheSavings, type RateTable } from "../usage/usagePricing.ts";

/** One projection turn with its owning bot, as SQL reads it off the payload. */
export interface BoardTurnRow {
  readonly botId: BotId;
  readonly happenedAt: string | null;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly model: string | null;
}

/** One started task's execution window — the wall-clock slice the board counts. */
export interface BoardTaskRow {
  readonly botId: BotId;
  readonly startedAt: string;
  readonly completedAt: string | null;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const emptyDay = (day: string): Mutable<BotUsageBoardDay> => ({
  day,
  costUsd: 0,
  unratedTurnCount: 0,
  inputTokens: 0,
  outputTokens: 0,
  unreportedTurnCount: 0,
  wallMs: 0,
  taskCount: 0,
});

const emptyBot = (botId: BotId): Mutable<BotUsageBoardBot> => ({
  botId,
  costUsd: 0,
  unratedTurnCount: 0,
  inputTokens: 0,
  outputTokens: 0,
  unreportedTurnCount: 0,
  turnCount: 0,
  wallMs: 0,
  taskCount: 0,
});

/**
 * Folds every bot's turns and task windows into the trailing-day timeline plus a per-bot ranking.
 * Empty days stay in the series so the chart reads as a timeline; cost honesty follows the per-task
 * rule — unrated turns never enter costUsd, they only raise the count the UI discloses. A running
 * task's wall clock measures up to now: that is elapsed time, not a guess.
 */
export function summarizeBotUsageBoard(
  turns: readonly BoardTurnRow[],
  tasks: readonly BoardTaskRow[],
  rates: RateTable,
  overrides: RateTable,
  timeZone: string,
  nowMs: number,
  windowDays: number,
): { readonly days: readonly BotUsageBoardDay[]; readonly bots: readonly BotUsageBoardBot[] } {
  const dayString = makeDayString(timeZone);
  // 12-hour steps cannot skip a calendar day, matching the per-bot buckets in botUsage.ts.
  // windowDays counts today: a 14-day board starts 13 midnights back, not 14.
  const windowStartMs = nowMs - (windowDays - 1) * 24 * 3_600_000;
  const orderedDays: string[] = [];
  {
    const seen = new Set<string>();
    for (let ms = windowStartMs; ms <= nowMs; ms += 12 * 3_600_000) {
      const day = dayString(ms);
      if (!seen.has(day)) {
        seen.add(day);
        orderedDays.push(day);
      }
    }
    const today = dayString(nowMs);
    if (!seen.has(today)) orderedDays.push(today);
  }

  const days = new Map<string, ReturnType<typeof emptyDay>>();
  for (const day of orderedDays) days.set(day, emptyDay(day));
  const bots = new Map<string, ReturnType<typeof emptyBot>>();
  const botFor = (botId: BotId) => {
    const existing = bots.get(botId);
    if (existing !== undefined) return existing;
    const created = emptyBot(botId);
    bots.set(botId, created);
    return created;
  };

  for (const turn of turns) {
    if (turn.happenedAt === null) continue;
    const ms = Date.parse(turn.happenedAt);
    if (!Number.isFinite(ms) || ms < windowStartMs) continue;
    const day = days.get(dayString(ms));
    if (day === undefined) continue;
    const bot = botFor(turn.botId);

    const input = turn.inputTokens ?? 0;
    const output = turn.outputTokens ?? 0;
    day.inputTokens += input;
    day.outputTokens += output;
    bot.inputTokens += input;
    bot.outputTokens += output;
    bot.turnCount += 1;

    const reportedNothing = turn.inputTokens === null && turn.outputTokens === null;
    if (reportedNothing) {
      day.unreportedTurnCount += 1;
      bot.unreportedTurnCount += 1;
      continue;
    }
    if (turn.model === null) continue;
    if (lookupRate(overrides, turn.model) === null && lookupRate(rates, turn.model) === null) {
      day.unratedTurnCount += 1;
      bot.unratedTurnCount += 1;
      continue;
    }
    const cached = turn.cachedInputTokens ?? 0;
    const creation = turn.cacheCreationTokens ?? 0;
    const priced = priceUsageWithCacheSavings(
      rates,
      {
        model: turn.model,
        totals: {
          uncachedInputTokens: Math.max(0, input - cached - creation),
          cachedInputTokens: cached,
          cacheCreationTokens: creation,
          outputTokens: output,
          reasoningTokens: turn.reasoningTokens ?? 0,
        },
        speed: "standard",
        modelCalls: 1,
        reportedCostUsd: null,
      },
      overrides,
    );
    day.costUsd += priced.costUsd;
    bot.costUsd += priced.costUsd;
  }

  for (const task of tasks) {
    const startMs = Date.parse(task.startedAt);
    if (!Number.isFinite(startMs) || startMs < windowStartMs) continue;
    const endMs = task.completedAt === null ? nowMs : Date.parse(task.completedAt);
    if (!Number.isFinite(endMs) || endMs <= startMs) continue;
    // Tasks rarely cross midnight; the started day owns the whole window rather than splitting it.
    const day = days.get(dayString(startMs));
    if (day === undefined) continue;
    const wallMs = endMs - startMs;
    day.wallMs += wallMs;
    day.taskCount += 1;
    const bot = botFor(task.botId);
    bot.wallMs += wallMs;
    bot.taskCount += 1;
  }

  const rankedBots = [...bots.values()].sort((a, b) => b.costUsd - a.costUsd);
  return { days: orderedDays.map((day) => days.get(day)!), bots: rankedBots };
}
