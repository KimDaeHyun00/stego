import type { BotTaskUsage } from "@stego-dev/contracts";
import { lookupRate, priceUsageWithCacheSavings, type RateTable } from "../usage/usagePricing.ts";

/**
 * One task's execution window. startedAt is the claim moment — never the enqueue — so a task
 * that waited in the queue does not swallow the previous task's turns. ISO strings compare
 * lexicographically because both sides are UTC.
 */
export interface TaskWindow {
  readonly taskId: string;
  readonly prompt: string;
  readonly threadId: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

/** One projection turn's usage slice with the model it ran on, as SQL reads it off the payload. */
export interface TaskUsageTurnRow {
  readonly threadId: string;
  readonly startedAt: string;
  readonly inputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly cacheCreationTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly model: string | null;
}

/**
 * Attributes a bot's turns to its tasks by execution window. Tasks are serial per bot, so a turn
 * can fall inside at most one window; turns outside every window — thread title generation, scan
 * threads — stay unattributed instead of padding the nearest task.
 */
export function attributeTurnsToTasks(
  tasks: readonly TaskWindow[],
  turns: readonly TaskUsageTurnRow[],
  rates: RateTable,
  overrides: RateTable,
): BotTaskUsage[] {
  const rows: BotTaskUsage[] = [];
  for (const task of tasks) {
    if (task.threadId === null || task.startedAt === null) continue;
    let inputTokens = 0;
    let inputReported = false;
    let outputTokens = 0;
    let outputReported = false;
    let cachedInputTokens = 0;
    let reasoningTokens = 0;
    let turnCount = 0;
    let unreportedTurnCount = 0;
    let costUsd = 0;
    let costKnown = true;

    for (const turn of turns) {
      if (turn.threadId !== task.threadId) continue;
      if (turn.startedAt < task.startedAt) continue;
      if (task.completedAt !== null && turn.startedAt >= task.completedAt) continue;
      turnCount += 1;

      if (turn.inputTokens !== null) {
        inputTokens += turn.inputTokens;
        inputReported = true;
      }
      if (turn.outputTokens !== null) {
        outputTokens += turn.outputTokens;
        outputReported = true;
      }
      cachedInputTokens += turn.cachedInputTokens ?? 0;
      reasoningTokens += turn.reasoningTokens ?? 0;

      const reportedNothing = turn.inputTokens === null && turn.outputTokens === null;
      if (reportedNothing) unreportedTurnCount += 1;

      if (!reportedNothing && turn.model !== null) {
        const input = turn.inputTokens ?? 0;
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
              outputTokens: turn.outputTokens ?? 0,
              reasoningTokens: turn.reasoningTokens ?? 0,
            },
            speed: "standard",
            modelCalls: 1,
            reportedCostUsd: null,
          },
          overrides,
        );
        if (lookupRate(overrides, turn.model) === null && lookupRate(rates, turn.model) === null) {
          costKnown = false;
        } else {
          costUsd += priced.costUsd;
        }
      }
    }

    if (turnCount === 0 && task.completedAt === null) continue;
    rows.push({
      taskId: task.taskId as BotTaskUsage["taskId"],
      prompt: task.prompt,
      completedAt: task.completedAt as BotTaskUsage["completedAt"],
      inputTokens: inputReported ? inputTokens : null,
      outputTokens: outputReported ? outputTokens : null,
      cachedInputTokens,
      reasoningTokens,
      // Zero dollars is a measurement too: it only counts when the provider reported something
      // to price. A task whose turns never reported usage shows the honest blank, not a fake zero.
      costUsd: costKnown && (inputReported || outputReported) ? costUsd : null,
      turnCount,
      unreportedTurnCount,
      wallMs:
        task.completedAt === null
          ? null
          : Math.max(0, Date.parse(task.completedAt) - Date.parse(task.startedAt)),
    });
  }
  return rows;
}
