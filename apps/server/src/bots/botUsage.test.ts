import { describe, expect, it } from "@effect/vitest";
import { foldSqlUsageRow, summarizeBotUsage, type BotUsageTurnRow } from "./botUsage.ts";

const NOW = Date.parse("2024-06-12T15:00:00.000Z");

function row(partial: Partial<BotUsageTurnRow> & { readonly happenedAt: string | null }) {
  return {
    inputTokens: 100,
    cachedInputTokens: 40,
    outputTokens: 20,
    reasoningTokens: 5,
    ...partial,
  } satisfies BotUsageTurnRow;
}

describe("foldSqlUsageRow", () => {
  const sqlRow = {
    input_tokens: null,
    cached_input: null,
    output_tokens: null,
    reasoning: null,
    other_input: null,
    other_output: null,
    happened_at: "2024-06-12T14:00:00.000Z",
  };

  it("keeps tokens null when neither the agent nor its subagents reported anything", () => {
    const row = foldSqlUsageRow(sqlRow);
    expect(row.inputTokens).toBeNull();
    expect(row.outputTokens).toBeNull();
  });

  it("adds subagent work onto the turn and treats zero as a real measurement", () => {
    const row = foldSqlUsageRow({
      ...sqlRow,
      input_tokens: 100,
      other_input: 25,
      output_tokens: 0,
    });
    expect(row.inputTokens).toBe(125);
    expect(row.outputTokens).toBe(0);
  });

  it("reads zero-token subagent work as reported when the main agent stayed silent", () => {
    const row = foldSqlUsageRow({ ...sqlRow, other_input: 30 });
    expect(row.inputTokens).toBe(30);
  });
});

describe("summarizeBotUsage", () => {
  it("folds a turn from moments ago into every bucket", () => {
    const summary = summarizeBotUsage(
      [row({ happenedAt: "2024-06-12T14:00:00.000Z" })],
      "UTC",
      NOW,
    );
    for (const bucket of [summary.today, summary.last7Days, summary.allTime]) {
      expect(bucket).toEqual({
        inputTokens: 100,
        cachedInputTokens: 40,
        outputTokens: 20,
        reasoningTokens: 5,
        turnCount: 1,
        unreportedTurnCount: 0,
      });
    }
  });

  it("ages turns out of the rolling window but never out of all time", () => {
    const summary = summarizeBotUsage(
      [
        row({ happenedAt: "2024-06-10T14:00:00.000Z" }),
        row({ happenedAt: "2024-06-01T14:00:00.000Z" }),
      ],
      "UTC",
      NOW,
    );
    expect(summary.today.turnCount).toBe(0);
    expect(summary.last7Days.turnCount).toBe(1);
    expect(summary.allTime.turnCount).toBe(2);
    expect(summary.allTime.inputTokens).toBe(200);
  });

  it("starts the seven-day window at the client's own midnight", () => {
    // June 12 06:30 UTC is still June 11 in Los Angeles, so it must not count as today there
    // while counting as today for a UTC reader looking at the same instant.
    const turn = row({ happenedAt: "2024-06-12T06:30:00.000Z" });
    expect(summarizeBotUsage([turn], "America/Los_Angeles", NOW).today.turnCount).toBe(0);
    expect(summarizeBotUsage([turn], "UTC", NOW).today.turnCount).toBe(1);
    // Either way the turn is inside the rolling week.
    expect(summarizeBotUsage([turn], "America/Los_Angeles", NOW).last7Days.turnCount).toBe(1);
  });

  it("keeps unparseable or missing timestamps in all time only", () => {
    const summary = summarizeBotUsage(
      [row({ happenedAt: null }), row({ happenedAt: "not a timestamp" })],
      "UTC",
      NOW,
    );
    expect(summary.allTime.turnCount).toBe(2);
    expect(summary.today.turnCount).toBe(0);
    expect(summary.last7Days.turnCount).toBe(0);
  });

  it("counts unreported turns separately so the totals read as undercounts", () => {
    const summary = summarizeBotUsage(
      [
        row({ happenedAt: "2024-06-12T14:00:00.000Z" }),
        row({
          happenedAt: "2024-06-12T13:00:00.000Z",
          inputTokens: null,
          cachedInputTokens: null,
          outputTokens: null,
          reasoningTokens: null,
        }),
      ],
      "UTC",
      NOW,
    );
    expect(summary.today.turnCount).toBe(2);
    expect(summary.today.unreportedTurnCount).toBe(1);
    expect(summary.today.inputTokens).toBe(100);
  });

  it("treats missing token fields as zero without losing the turn", () => {
    const summary = summarizeBotUsage(
      [
        row({
          happenedAt: "2024-06-12T14:00:00.000Z",
          inputTokens: null,
          cachedInputTokens: null,
          outputTokens: null,
          reasoningTokens: null,
        }),
      ],
      "UTC",
      NOW,
    );
    expect(summary.today).toEqual({
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      turnCount: 1,
      unreportedTurnCount: 1,
    });
  });
});
