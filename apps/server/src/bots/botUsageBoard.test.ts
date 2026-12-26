import { describe, expect, it } from "@effect/vitest";

import { BotId } from "@stego-dev/contracts";

import { summarizeBotUsageBoard, type BoardTaskRow, type BoardTurnRow } from "./botUsageBoard.ts";
import type { RateTable } from "../usage/usagePricing.ts";

// 2026-01-15T12:00:00Z — midday so no timezone lands on a different date.
const NOW = Date.parse("2026-01-15T12:00:00.000Z");

const turn = (over: Partial<BoardTurnRow>): BoardTurnRow => ({
  botId: BotId.make("bot:alpha"),
  happenedAt: "2026-01-15T10:00:00.000Z",
  inputTokens: 1000,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  outputTokens: 100,
  reasoningTokens: 0,
  model: "test-model",
  ...over,
});

const task = (over: Partial<BoardTaskRow>): BoardTaskRow => ({
  botId: BotId.make("bot:alpha"),
  startedAt: "2026-01-15T09:00:00.000Z",
  completedAt: "2026-01-15T09:30:00.000Z",
  ...over,
});

// $1/$3 per million input/output — 1000 in + 100 out costs exactly $0.0013.
const rates: RateTable = new Map([
  [
    "test-model",
    {
      inputCostPerToken: 1e-6,
      outputCostPerToken: 3e-6,
      cacheReadCostPerToken: 1e-7,
      cacheCreationCostPerToken: 1.25e-6,
      cacheCreation1hCostPerToken: 1.25e-6,
      fast: null,
      ultrafast: null,
      contextTiers: [],
    },
  ],
]);
const noRates: RateTable = new Map();
const summarize = (
  turns: readonly BoardTurnRow[],
  tasks: readonly BoardTaskRow[],
  windowDays = 14,
) => summarizeBotUsageBoard(turns, tasks, rates, noRates, "UTC", NOW, windowDays);

describe("summarizeBotUsageBoard", () => {
  it("keeps empty days in the series so the chart reads as a timeline", () => {
    const { days } = summarize([turn({})], []);
    expect(days.length).toBe(14);
    const today = days[days.length - 1]!;
    expect(today.day).toBe("2026-01-15");
    expect(days[0]!.costUsd).toBe(0);
    expect(today.costUsd).toBeCloseTo(0.0013, 9);
  });

  it("drops turns older than the window", () => {
    const { days, bots } = summarize([turn({ happenedAt: "2025-12-01T10:00:00.000Z" })], []);
    expect(days.every((day) => day.costUsd === 0)).toBe(true);
    expect(bots.length).toBe(0);
  });

  it("counts the oldest day from midnight, whatever the time is now", () => {
    const { days } = summarize(
      [
        turn({ happenedAt: "2026-01-01T23:59:00.000Z" }),
        turn({ happenedAt: "2026-01-02T00:01:00.000Z" }),
      ],
      [task({ startedAt: "2026-01-02T00:01:00.000Z", completedAt: "2026-01-02T00:11:00.000Z" })],
    );
    expect(days.length).toBe(14);
    expect(days[0]).toMatchObject({ day: "2026-01-02", inputTokens: 1000, wallMs: 10 * 60_000 });
  });

  it("splits every day between the bots without losing or inventing anything", () => {
    const beta = BotId.make("bot:beta");
    const { days, bots } = summarize(
      [
        turn({}),
        turn({ happenedAt: "2026-01-12T10:00:00.000Z" }),
        turn({ botId: beta, outputTokens: 900 }),
        turn({ botId: beta, model: "never-heard-of-it" }),
        turn({ botId: beta, inputTokens: null, outputTokens: null }),
      ],
      [task({}), task({ botId: beta, startedAt: "2026-01-12T09:00:00.000Z", completedAt: null })],
    );
    const figures = [
      "costUsd",
      "unratedTurnCount",
      "inputTokens",
      "outputTokens",
      "unreportedTurnCount",
      "wallMs",
      "taskCount",
    ] as const;
    const add = (parts: readonly Record<(typeof figures)[number], number>[]) =>
      figures.map((figure) => parts.reduce((sum, part) => sum + part[figure], 0));
    for (const day of days) {
      const parts = bots.flatMap((bot) => bot.days.filter((own) => own.day === day.day));
      add(parts).forEach((sum, index) => expect(sum).toBeCloseTo(day[figures[index]!], 9));
    }
    for (const bot of bots) {
      add(bot.days).forEach((sum, index) => expect(sum).toBeCloseTo(bot[figures[index]!], 9));
    }
    expect(bots.map((bot) => bot.days.map((day) => day.day))).toEqual([
      ["2026-01-12", "2026-01-15"],
      ["2026-01-12", "2026-01-15"],
    ]);
  });

  it("counts unreported turns without inventing tokens", () => {
    const { days, bots } = summarize([turn({ inputTokens: null, outputTokens: null })], []);
    const today = days[days.length - 1]!;
    expect(today.unreportedTurnCount).toBe(1);
    expect(today.inputTokens).toBe(0);
    expect(bots[0]!.unreportedTurnCount).toBe(1);
  });

  it("keeps unrated cost out of the total and discloses the count", () => {
    const { days, bots } = summarize(
      // Cursor and ACP agents do not always say which model answered.
      [turn({ model: "never-heard-of-it" }), turn({ model: null })],
      [],
    );
    const today = days[days.length - 1]!;
    expect(today.costUsd).toBe(0);
    expect(today.unratedTurnCount).toBe(2);
    expect(bots[0]!.unratedTurnCount).toBe(2);
    expect(bots[0]!.costUsd).toBe(0);
  });

  it("prices cache reads at their own rate", () => {
    const { days } = summarize(
      [turn({ inputTokens: 1000, cachedInputTokens: 900, outputTokens: 0 })],
      [],
    );
    const today = days[days.length - 1]!;
    // 100 uncached at $1/M + 900 cached at $0.1/M = $0.0001 + $0.00009
    expect(today.costUsd).toBeCloseTo(0.00019, 9);
  });

  it("attributes task wall time to the started day and counts running tasks up to now", () => {
    const { days } = summarize(
      [],
      [
        task({}),
        task({
          startedAt: "2026-01-15T11:00:00.000Z",
          completedAt: null,
        }),
      ],
    );
    const today = days[days.length - 1]!;
    // 30 minutes completed + 1 hour still running
    expect(today.wallMs).toBe(30 * 60_000 + 60 * 60_000);
    expect(today.taskCount).toBe(2);
  });

  it("ranks bots by cost, most expensive first", () => {
    const { bots } = summarize(
      [
        turn({ botId: BotId.make("bot:cheap"), outputTokens: 100 }),
        turn({ botId: BotId.make("bot:pricey"), outputTokens: 900 }),
      ],
      [],
    );
    expect(bots.map((bot) => bot.botId)).toEqual(["bot:pricey", "bot:cheap"]);
  });
});
