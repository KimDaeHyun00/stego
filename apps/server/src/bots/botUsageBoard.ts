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
  days: [],
});

/**
 * Folds every bot's turns and task windows into the trailing-day timeline plus a per-bot ranking.
 * Empty days stay in the timeline; a bot lists only the days it worked. Cost honesty follows the
 * per-task rule — unrated turns never enter costUsd, they only raise the count the UI discloses. A
 * running task's wall clock measures up to now: that is elapsed time, not a guess.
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
  // 12-hour steps cannot skip a calendar day, matching the per-bot buckets in botUsage.ts. They start
  // more than a day early, so the oldest day counts from its midnight; the day map drops the surplus.
  const windowStartMs = nowMs - (windowDays + 1) * 24 * 3_600_000;
  let orderedDays: string[] = [];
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
    orderedDays = orderedDays.slice(-windowDays);
  }

  const days = new Map<string, ReturnType<typeof emptyDay>>();
  for (const day of orderedDays) days.set(day, emptyDay(day));
  const bots = new Map<string, ReturnType<typeof emptyBot>>();
  const botDays = new Map<string, Map<string, ReturnType<typeof emptyDay>>>();
  /** What a figure counts toward: its day, its bot and the bot's own day. */
  const cellsFor = (botId: BotId, ms: number) => {
    const day = days.get(dayString(ms));
    if (day === undefined) return undefined;
    const bot = bots.get(botId) ?? emptyBot(botId);
    bots.set(botId, bot);
    const ownDays = botDays.get(botId) ?? new Map<string, ReturnType<typeof emptyDay>>();
    botDays.set(botId, ownDays);
    const ownDay = ownDays.get(day.day) ?? emptyDay(day.day);
    ownDays.set(day.day, ownDay);
    return [day, bot, ownDay] as const;
  };

  for (const turn of turns) {
    if (turn.happenedAt === null) continue;
    const ms = Date.parse(turn.happenedAt);
    if (!Number.isFinite(ms) || ms < windowStartMs) continue;
    const cells = cellsFor(turn.botId, ms);
    if (cells === undefined) continue;
    cells[1].turnCount += 1;

    const input = turn.inputTokens ?? 0;
    const output = turn.outputTokens ?? 0;
    for (const cell of cells) {
      cell.inputTokens += input;
      cell.outputTokens += output;
    }

    const reportedNothing = turn.inputTokens === null && turn.outputTokens === null;
    if (reportedNothing) {
      for (const cell of cells) cell.unreportedTurnCount += 1;
      continue;
    }
    // A turn that does not name its model has no known price either.
    if (
      turn.model === null ||
      (lookupRate(overrides, turn.model) === null && lookupRate(rates, turn.model) === null)
    ) {
      for (const cell of cells) cell.unratedTurnCount += 1;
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
    for (const cell of cells) cell.costUsd += priced.costUsd;
  }

  for (const task of tasks) {
    const startMs = Date.parse(task.startedAt);
    if (!Number.isFinite(startMs) || startMs < windowStartMs) continue;
    const endMs = task.completedAt === null ? nowMs : Date.parse(task.completedAt);
    if (!Number.isFinite(endMs) || endMs <= startMs) continue;
    // Tasks rarely cross midnight; the started day owns the whole window rather than splitting it.
    for (const cell of cellsFor(task.botId, startMs) ?? []) {
      cell.wallMs += endMs - startMs;
      cell.taskCount += 1;
    }
  }

  for (const bot of bots.values()) {
    bot.days = orderedDays.flatMap((day) => botDays.get(bot.botId)?.get(day) ?? []);
  }
  const rankedBots = [...bots.values()].sort((a, b) => b.costUsd - a.costUsd);
  return { days: orderedDays.map((day) => days.get(day)!), bots: rankedBots };
}
