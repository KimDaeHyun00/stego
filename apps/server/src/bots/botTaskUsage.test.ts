import { describe, expect, it } from "@effect/vitest";

import { attributeTurnsToTasks, type TaskUsageTurnRow, type TaskWindow } from "./botTaskUsage.ts";
import type { RateTable } from "../usage/usagePricing.ts";

const task = (over: Partial<TaskWindow>): TaskWindow => ({
  taskId: "bot-task:a",
  prompt: "inspect the workspace",
  threadId: "thread:1",
  startedAt: "2026-01-01T00:01:00.000Z",
  completedAt: "2026-01-01T00:03:00.000Z",
  ...over,
});

const turn = (over: Partial<TaskUsageTurnRow>): TaskUsageTurnRow => ({
  threadId: "thread:1",
  startedAt: "2026-01-01T00:01:30.000Z",
  inputTokens: 1000,
  cachedInputTokens: 200,
  cacheCreationTokens: 0,
  outputTokens: 100,
  reasoningTokens: 0,
  model: null,
  ...over,
});

// $1/$3 per million input/output, cache reads at 10% — small round numbers keep the math readable.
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
const noOverrides: RateTable = new Map();

describe("attributeTurnsToTasks", () => {
  it("attributes a turn inside the window and prices it", () => {
    const rows = attributeTurnsToTasks(
      [task({})],
      [turn({ model: "test-model" })],
      rates,
      noOverrides,
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.inputTokens).toBe(1000);
    expect(row.outputTokens).toBe(100);
    expect(row.cachedInputTokens).toBe(200);
    expect(row.turnCount).toBe(1);
    // uncached 800 * 1e-6 + cacheRead 200 * 1e-7 + output 100 * 3e-6
    expect(row.costUsd).toBeCloseTo(800e-6 + 200e-7 + 300e-6, 9);
    expect(row.wallMs).toBe(120_000);
  });

  it("excludes turns outside the execution window", () => {
    const rows = attributeTurnsToTasks(
      [task({})],
      [
        turn({ startedAt: "2026-01-01T00:00:30.000Z" }), // before the claim
        turn({ startedAt: "2026-01-01T00:03:00.000Z" }), // at completion: outside
        turn({ startedAt: "2026-01-01T00:02:00.000Z" }), // inside
      ],
      rates,
      noOverrides,
    );
    expect(rows[0]!.turnCount).toBe(1);
    expect(rows[0]!.inputTokens).toBe(1000);
  });

  it("never lets a queued task swallow the previous task's turns", () => {
    const rows = attributeTurnsToTasks(
      [
        task({ taskId: "bot-task:first" }),
        task({
          taskId: "bot-task:second",
          startedAt: "2026-01-01T00:03:00.000Z",
          completedAt: "2026-01-01T00:05:00.000Z",
        }),
      ],
      [
        turn({ startedAt: "2026-01-01T00:02:00.000Z" }),
        turn({ startedAt: "2026-01-01T00:04:00.000Z" }),
      ],
      rates,
      noOverrides,
    );
    expect(rows[0]!.turnCount).toBe(1);
    expect(rows[1]!.turnCount).toBe(1);
  });

  it("keeps null honest for unreported directions", () => {
    const rows = attributeTurnsToTasks(
      [task({})],
      [turn({ inputTokens: null, outputTokens: null, cachedInputTokens: null })],
      rates,
      noOverrides,
    );
    expect(rows[0]!.inputTokens).toBeNull();
    expect(rows[0]!.outputTokens).toBeNull();
    expect(rows[0]!.unreportedTurnCount).toBe(1);
  });

  it("keeps cost null when nothing was reported to price", () => {
    const rows = attributeTurnsToTasks(
      [task({})],
      [turn({ inputTokens: null, outputTokens: null, model: "test-model" })],
      rates,
      noOverrides,
    );
    expect(rows[0]!.costUsd).toBeNull();
  });

  it("reports null cost when the model has no rate", () => {
    const rows = attributeTurnsToTasks(
      [task({})],
      [turn({ model: "unlisted-model" })],
      rates,
      noOverrides,
    );
    expect(rows[0]!.costUsd).toBeNull();
    expect(rows[0]!.turnCount).toBe(1);
  });

  it("prices with owner overrides when present", () => {
    const overrides: RateTable = new Map([
      [
        "test-model",
        {
          inputCostPerToken: 2e-6,
          outputCostPerToken: 6e-6,
          cacheReadCostPerToken: 2e-7,
          cacheCreationCostPerToken: 2.5e-6,
          cacheCreation1hCostPerToken: 2.5e-6,
          fast: null,
          ultrafast: null,
          contextTiers: [],
        },
      ],
    ]);
    const rows = attributeTurnsToTasks(
      [task({})],
      [turn({ model: "test-model" })],
      rates,
      overrides,
    );
    // uncached 800 * 2e-6 + cacheRead 200 * 2e-7 + output 100 * 6e-6
    expect(rows[0]!.costUsd).toBeCloseTo(800 * 2e-6 + 200 * 2e-7 + 100 * 6e-6, 9);
  });

  it("leaves wall time null while the task runs", () => {
    const rows = attributeTurnsToTasks(
      [task({ completedAt: null })],
      [turn({ model: "test-model" })],
      rates,
      noOverrides,
    );
    expect(rows[0]!.wallMs).toBeNull();
  });

  it("skips tasks that never started", () => {
    const rows = attributeTurnsToTasks(
      [task({ threadId: null, startedAt: null, completedAt: null })],
      [turn({})],
      rates,
      noOverrides,
    );
    expect(rows).toHaveLength(0);
  });

  it("ignores turns in other threads", () => {
    const rows = attributeTurnsToTasks(
      [task({})],
      [turn({ threadId: "thread:scan" })],
      rates,
      noOverrides,
    );
    expect(rows[0]!.turnCount).toBe(0);
  });
});
