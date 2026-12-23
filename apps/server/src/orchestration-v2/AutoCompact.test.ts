import { describe, expect, it } from "@effect/vitest";
import {
  AUTO_COMPACT_WINDOW_OPTION_ID,
  BotId,
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  resolveEffectiveAutoCompactWindow,
} from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";

import { evaluateAutoCompactAfterRun, type AutoCompactRecords } from "./AutoCompact.ts";

const NOW_MS = Date.parse("2026-10-19T12:00:00.000Z");
const MINUTE_MS = 60_000;
const at = (offset = 0) => DateTime.makeUnsafe(NOW_MS + offset);
const threadId = ThreadId.make("auto-compact-thread");
const runId = RunId.make("run-1");
const instanceId = ProviderInstanceId.make("antigravity");
const providerThreadId = ProviderThreadId.make("provider-thread-1");
const modelSelection = {
  instanceId,
  model: "gemini-4-neon",
  options: [{ id: AUTO_COMPACT_WINDOW_OPTION_ID, value: "200000" }],
};

function makeRecords(
  overrides: {
    readonly usedTokens?: number;
    readonly userText?: string;
    readonly botId?: BotId;
    readonly runningSecondTurn?: boolean;
  } = {},
): AutoCompactRecords {
  const messageId = MessageId.make("message-1");
  const nodeId = NodeId.make("root-node");
  return {
    thread: {
      id: threadId,
      projectId: ProjectId.make("project"),
      title: "Auto compact thread",
      createdBy: "user",
      creationSource: "web",
      providerInstanceId: instanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      activeProviderThreadId: providerThreadId,
      ...(overrides.botId === undefined ? {} : { botId: overrides.botId }),
      lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
      forkedFrom: null,
      createdAt: at(-MINUTE_MS),
      updatedAt: at(),
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: at(),
      deletedAt: null,
    },
    runs: [
      {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: nodeId,
        activeAttemptId: null,
        status: "completed",
        requestedAt: at(-MINUTE_MS),
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        checkpointId: null,
        contextHandoffId: null,
      },
      ...(overrides.runningSecondTurn
        ? [
            {
              id: RunId.make("run-2"),
              threadId,
              ordinal: 2,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId,
              userMessageId: MessageId.make("message-2"),
              rootNodeId: nodeId,
              activeAttemptId: null,
              status: "running" as const,
              requestedAt: at(),
              startedAt: at(),
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            },
          ]
        : []),
    ],
    messages: [
      {
        id: messageId,
        threadId,
        runId,
        nodeId,
        role: "user",
        text: overrides.userText ?? "Refactor the scheduler",
        attachments: [],
        streaming: false,
        createdBy: "user",
        creationSource: "web",
        createdAt: at(-MINUTE_MS),
        updatedAt: at(-MINUTE_MS),
      },
    ],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make("antigravity"),
        providerInstanceId: instanceId,
        providerSessionId: null,
        appThreadId: threadId,
        ownerNodeId: nodeId,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "idle",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        pendingBackgroundTasks: [],
        createdAt: at(-MINUTE_MS),
        updatedAt: at(),
      },
    ],
    providerTurns: [
      {
        id: ProviderTurnId.make("provider-turn-1"),
        providerThreadId,
        nodeId,
        runAttemptId: null,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: at(-MINUTE_MS),
        completedAt: at(),
        tokenUsage: {
          usedTokens: overrides.usedTokens ?? 215_000,
          maxTokens: 1_000_000,
          updatedAt: DateTime.formatIso(at()),
        },
      },
    ],
    runtimeRequests: [],
    turnItems: [],
    contextTransfers: [],
  };
}

describe("evaluateAutoCompactAfterRun", () => {
  it("triggers when usage meets or exceeds the configured threshold on code and bot threads", () => {
    const decision = evaluateAutoCompactAfterRun(
      makeRecords({ usedTokens: 205_000, botId: BotId.make("bot-1") }),
      200_000,
    );
    expect(decision).toEqual({
      runId,
      providerThreadId,
      usedTokens: 205_000,
      thresholdTokens: 200_000,
    });
  });

  it("skips when usage is below the threshold", () => {
    expect(evaluateAutoCompactAfterRun(makeRecords({ usedTokens: 199_999 }), 200_000)).toBeNull();
  });

  it("skips when the completed turn was already a /compact command", () => {
    expect(
      evaluateAutoCompactAfterRun(
        makeRecords({ usedTokens: 250_000, userText: "/compact" }),
        200_000,
      ),
    ).toBeNull();
  });

  it("skips when another run is already active", () => {
    expect(
      evaluateAutoCompactAfterRun(
        makeRecords({ usedTokens: 250_000, runningSecondTurn: true }),
        200_000,
      ),
    ).toBeNull();
  });

  it("avoids compaction loops when usage did not grow meaningfully after a prior trigger", () => {
    const guard = { providerThreadId, lastTriggeredAtTokens: 215_000 };
    expect(
      evaluateAutoCompactAfterRun(makeRecords({ usedTokens: 217_000 }), 200_000, guard),
    ).toBeNull();
    expect(
      evaluateAutoCompactAfterRun(makeRecords({ usedTokens: 225_000 }), 200_000, guard),
    ).not.toBeNull();
  });
});

describe("resolveEffectiveAutoCompactWindow", () => {
  it("prefers explicit modelSelection option over instance default and honors off", () => {
    const settings = {
      providerInstances: {
        ...DEFAULT_SERVER_SETTINGS.providerInstances,
        [instanceId]: {
          id: instanceId,
          driver: ProviderDriverKind.make("antigravity"),
          label: "Antigravity",
          config: { enabled: true, autoCompactWindow: "400000" },
        },
      },
    };
    expect(
      resolveEffectiveAutoCompactWindow(
        { options: [{ id: AUTO_COMPACT_WINDOW_OPTION_ID, value: "200000" }] },
        settings,
        instanceId,
      ),
    ).toBe(200_000);
    expect(
      resolveEffectiveAutoCompactWindow(
        { options: [{ id: AUTO_COMPACT_WINDOW_OPTION_ID, value: "off" }] },
        settings,
        instanceId,
      ),
    ).toBe("off");
    expect(resolveEffectiveAutoCompactWindow({ options: [] }, settings, instanceId)).toBe(400_000);
  });
});
