import { BotId, type BotUsageBoardDay, type BotUsageBoardResult } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { buildBotUsageChart, dayShares, rowFigures, usageAmount } from "./botUsageChart";

const METRICS = ["cost", "tokens", "time"] as const;
const bots = Array.from({ length: 8 }, (_, index) => BotId.make(`bot-${index}`));
const archived = bots[7]!;
const team = new Set(bots.slice(0, 7));

const day = (name: string, scale: number): BotUsageBoardDay => ({
  day: name,
  costUsd: scale * 0.13,
  unratedTurnCount: scale % 2,
  inputTokens: scale * 1000,
  outputTokens: scale * 10,
  unreportedTurnCount: scale % 3,
  wallMs: scale * 60_000,
  taskCount: 1,
});
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const together = (name: string, parts: readonly BotUsageBoardDay[]): BotUsageBoardDay => ({
  ...day(name, 0),
  costUsd: sum(parts.map((part) => part.costUsd)),
  inputTokens: sum(parts.map((part) => part.inputTokens)),
  outputTokens: sum(parts.map((part) => part.outputTokens)),
  wallMs: sum(parts.map((part) => part.wallMs)),
});

/** What the server answers: eight bots, each of them idle on every third day. */
function board(length: number): BotUsageBoardResult {
  const names = Array.from(
    { length },
    (_, index) => `2026-11-${String(index + 1).padStart(2, "0")}`,
  );
  const perBot = bots.map((_, bot) =>
    names.flatMap((name, index) => ((bot + index) % 3 === 0 ? [] : [day(name, bot * 7 + index)])),
  );
  return {
    timeZone: "UTC",
    days: names.map((name) =>
      together(
        name,
        perBot.flat().filter((own) => own.day === name),
      ),
    ),
    bots: bots.map((botId, bot) => {
      const { day: _, ...figures } = together("", perBot[bot]!);
      return { botId, ...figures, turnCount: 1, days: perBot[bot]! };
    }),
  };
}

describe("buildBotUsageChart", () => {
  it("adds up to the header in the bars and in the rows, whoever is left out", () => {
    for (const metric of METRICS) {
      for (const period of [7, 14, 30]) {
        const chart = buildBotUsageChart(board(30), team, period, metric);
        const amounts = (name: string | null) =>
          chart.rows.map((row) => usageAmount(rowFigures(chart, row, name), metric));

        expect(chart.days).toHaveLength(period);
        expect(sum(amounts(null))).toBeCloseTo(usageAmount(chart.total, metric), 6);
        expect(sum(chart.days.map((own) => usageAmount(own, metric)))).toBeCloseTo(
          usageAmount(chart.total, metric),
          6,
        );
        for (const own of chart.days) {
          const shares = dayShares(chart, own, metric).map((share) => share.percent);
          expect(sum(shares)).toBeCloseTo(100, 6);
          expect(sum(amounts(own.day))).toBeCloseTo(usageAmount(own, metric), 6);
        }
        // Five by name, the most first; the sixth, the seventh and the archived one together.
        const named = chart.rows.slice(0, -1);
        expect(named).toHaveLength(5);
        expect(named.map((row) => row.botId)).not.toContain(archived);
        expect(amounts(null).slice(0, 5)).toEqual(
          amounts(null)
            .slice(0, 5)
            .toSorted((a, b) => b - a),
        );
        expect(chart.rows.at(-1)?.botId).toBeNull();
      }
    }
  });

  it("keeps whole bars and the bots' own totals with a server that does not split its days", () => {
    const answer = board(14);
    const older = { ...answer, bots: answer.bots.map((bot) => ({ ...bot, days: [] })) };
    for (const period of [7, 14]) {
      const chart = buildBotUsageChart(older, team, period, "cost");
      const last = chart.days.at(-1)!;
      expect(chart.total.costUsd).toBeCloseTo(
        sum(older.days.slice(-period).map((own) => own.costUsd)),
        6,
      );
      expect(dayShares(chart, last, "cost")).toEqual([{ botId: null, percent: 100 }]);
      expect(chart.rows[0]!.total.costUsd).toBe(
        Math.max(...older.bots.slice(0, 7).map((bot) => bot.costUsd)),
      );
      expect(rowFigures(chart, chart.rows[0]!, last.day)).toBe(chart.rows[0]!.total);
    }
  });
});
