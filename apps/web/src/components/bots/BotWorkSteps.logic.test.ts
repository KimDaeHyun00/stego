import {
  PlanId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2TurnItem,
} from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { m } from "~/i18n/messages";
import { deriveTimelineEntriesFromVisibleTurnItems } from "~/session-logic";
import { botDoingLabel, botStepLabel } from "./BotWorkSteps.logic";

const at = DateTime.makeUnsafe("2026-12-23T09:00:00.000Z");
const threadId = ThreadId.make("thread-1");
const base = {
  id: TurnItemId.make("item-1"),
  threadId,
  runId: RunId.make("run-1"),
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "running",
  title: null,
  startedAt: at,
  completedAt: null,
  updatedAt: at,
} as const;

const steps: ReadonlyArray<readonly [raw: string, item: OrchestrationV2TurnItem]> = [
  [
    "src/secret.ts",
    { ...base, type: "dynamic_tool", toolName: "Read", input: { file_path: "src/secret.ts" } },
  ],
  ["git", { ...base, type: "command_execution", input: "git push origin main" }],
  ["ToolSearch", { ...base, type: "dynamic_tool", toolName: "ToolSearch", input: {} }],
  [
    "Rewrite the parser",
    {
      ...base,
      type: "todo_list",
      planId: PlanId.make("plan-1"),
      steps: [{ id: "step-1", text: "Rewrite the parser", status: "running" }],
    },
  ],
  [
    "2/10",
    {
      ...base,
      type: "error",
      failure: { class: "transport_error", message: "socket hang up", code: null, retryable: true },
      retry: { attempt: 2, maxAttempts: 10, retryDelayMs: null },
    },
  ],
];

describe("what a bot says it is doing", () => {
  it.each(steps)("leaves out %s, which its step in the work shows", (raw, item) => {
    const [entry] = deriveTimelineEntriesFromVisibleTurnItems({
      visibleTurnItems: [
        { position: 0, visibility: "local", sourceThreadId: threadId, sourceItemId: item.id, item },
      ],
      optimisticMessages: [],
    });
    if (entry?.kind !== "work") throw new Error("Expected a step of the work.");
    expect(botDoingLabel(entry.entry, m)).not.toContain(raw);
    expect(botStepLabel(entry.entry, undefined, true, m)).toContain(raw);
  });
});
