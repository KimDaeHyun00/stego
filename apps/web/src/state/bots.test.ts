import {
  BotId,
  BotTaskId,
  EnvironmentId,
  ThreadId,
  type BotSuggestion,
  type BotTask,
} from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { classifyBotStatus, waitsForOwner } from "../components/bots/BotStatus.logic";
import {
  botActivity,
  botComposerDraftKey,
  botComposerReplyKey,
  botRuntimeWaits,
  botStandaloneScanShells,
  openBotRequests,
  pendingBotRequests,
  type BotWaitShell,
} from "./bots";

let sequence = 0;
function task(overrides: Partial<BotTask> & { readonly ordinal: number }): BotTask {
  sequence += 1;
  return {
    id: BotTaskId.make(`bot-task:t${sequence}`),
    botId: BotId.make("bot:a"),
    prompt: "do the thing",
    status: "done",
    threadId: null,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind: "task",
    replyExcerpt: null,
    failureDetail: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    ...overrides,
  } as BotTask;
}

function shell(overrides: Partial<BotWaitShell> & { readonly id: ThreadId }): BotWaitShell {
  return {
    environmentId: EnvironmentId.make("env-1"),
    botId: BotId.make("bot:a"),
    title: "Ada: looking around",
    latestRun: { status: "waiting" } as BotWaitShell["latestRun"],
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    updatedAt: "2026-06-01T08:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

describe("pendingBotRequests", () => {
  it("sees approvals and unanswered questions, ignoring ordinary finished work", () => {
    const approval = task({ ordinal: 1, status: "awaiting_approval" });
    const question = task({ ordinal: 2, status: "done", outcome: "needs_input" });
    const plain = task({ ordinal: 3, status: "done", outcome: "verified" });
    expect(pendingBotRequests([plain, question, approval]).map((t) => t.ordinal)).toEqual([1, 2]);
  });

  it("an answer row resolves only the question it points at", () => {
    const first = task({ ordinal: 1, status: "done", outcome: "needs_input" });
    const second = task({ ordinal: 2, status: "done", outcome: "needs_input" });
    const answer = task({ ordinal: 3, status: "queued", replyToTaskId: second.id });
    expect(pendingBotRequests([first, second, answer]).map((t) => t.id)).toEqual([first.id]);
  });

  it("a cancelled answer leaves the question open", () => {
    const question = task({ ordinal: 1, status: "done", outcome: "needs_input" });
    const answer = task({ ordinal: 2, status: "cancelled", replyToTaskId: question.id });
    expect(pendingBotRequests([question, answer]).map((t) => t.id)).toEqual([question.id]);
  });

  it("unrelated later chat does not resolve a question", () => {
    const question = task({ ordinal: 1, status: "done", outcome: "needs_input" });
    const chat = task({ ordinal: 2, kind: "chat", status: "done" });
    expect(pendingBotRequests([question, chat]).map((t) => t.id)).toEqual([question.id]);
  });

  it("what the owner says in the thread that asked does", () => {
    const threadId = ThreadId.make("thread:master");
    const asked = task({ ordinal: 2, outcome: "needs_input", threadId });
    const before = task({ ordinal: 1, kind: "chat", threadId });
    const report = task({ ordinal: 3, threadId });
    const said = task({ ordinal: 4, kind: "chat", threadId });
    expect(openBotRequests([before, asked, report]).map((t) => t.id)).toEqual([asked.id]);
    expect(openBotRequests([before, asked, report, said])).toEqual([]);
  });

  it("several outstanding questions stay independently open", () => {
    const first = task({ ordinal: 1, status: "done", outcome: "needs_input" });
    const second = task({ ordinal: 2, status: "done", outcome: "needs_input" });
    const answer = task({ ordinal: 3, status: "done", replyToTaskId: first.id });
    expect(pendingBotRequests([first, second, answer]).map((t) => t.id)).toEqual([second.id]);
  });
});

describe("a question about work another bot assigned", () => {
  const assignment = BotTaskId.make("bot-task:assignment");
  const asked = task({
    ordinal: 1,
    status: "done",
    outcome: "needs_input",
    delegatedByTaskId: assignment,
  });
  const askedLater = task({
    ordinal: 2,
    status: "done",
    outcome: "needs_input",
    continuesTaskId: asked.id,
  });

  it("waits for that bot, not for the owner, who can still answer it in the chat", () => {
    expect(pendingBotRequests([asked])).toEqual([]);
    expect(openBotRequests([asked]).map((t) => t.id)).toEqual([asked.id]);
  });

  it("is settled once the bot goes on with something", () => {
    expect(openBotRequests([asked, askedLater]).map((t) => t.id)).toEqual([askedLater.id]);
  });

  it("does not hide a plan the owner has to approve", () => {
    const plan = task({ ordinal: 3, status: "awaiting_approval", delegatedByTaskId: assignment });
    expect(pendingBotRequests([asked, plan]).map((t) => t.id)).toEqual([plan.id]);
  });
});

describe("botActivity pending", () => {
  it("opens the earliest request even when a later plan also needs approval", () => {
    const question = task({ ordinal: 1, status: "done", outcome: "needs_input" });
    const approval = task({ ordinal: 2, status: "awaiting_approval" });
    const activity = botActivity([approval, question]);
    expect(activity.pending?.id).toBe(question.id);
    expect(activity.needsApproval).toBe(true);
  });

  it("waits for the owner while the bot asks for one more bot", () => {
    const request = {
      id: "bot-suggestion:hire",
      botId: BotId.make("bot:a"),
      status: "pending",
      hire: { name: "Painter" },
    } as unknown as BotSuggestion;
    const other = { ...request, botId: BotId.make("bot:b") };
    const answered = { ...request, status: "started" } as BotSuggestion;
    const own = [task({ ordinal: 1, status: "active" })];
    const activity = (suggestions: ReadonlyArray<BotSuggestion>) =>
      botActivity(own, undefined, undefined, undefined, suggestions);
    expect(activity([request])).toMatchObject({ needsApproval: true, hire: request });
    expect(activity([other, answered])).toMatchObject({ needsApproval: false, hire: null });
  });

  it("falls back to the earliest open question", () => {
    const first = task({ ordinal: 1, status: "done", outcome: "needs_input" });
    const second = task({ ordinal: 2, status: "done", outcome: "needs_input" });
    expect(botActivity([second, first]).pending?.id).toBe(first.id);
  });

  it("has no pending request once the question is answered", () => {
    const question = task({ ordinal: 1, status: "done", outcome: "needs_input" });
    const answer = task({ ordinal: 2, status: "queued", replyToTaskId: question.id });
    expect(botActivity([question, answer]).pending).toBeNull();
  });

  it("stays busy in the gap between two turns in line", () => {
    const finished = task({ ordinal: 1, status: "done" });
    const next = task({ ordinal: 2, status: "queued" });
    expect(botActivity([finished, next]).working).toBe(true);
    expect(botActivity([finished]).working).toBe(false);
  });

  it("is paused, without needing its owner, while its work waits for something to pass", () => {
    const failureDetail = { class: "usage_limit" } as BotTask["failureDetail"];
    const held = task({ ordinal: 1, status: "queued", failureDetail });
    const next = task({ ordinal: 2, status: "queued" });
    const status = classifyBotStatus(botActivity([held, next]));
    expect(status).toBe("paused");
    expect(waitsForOwner(status)).toBe(false);
    // What the bot is on counts, not what failed before it or what stands behind it.
    const working = task({ ordinal: 2, status: "active" });
    const failed = task({ ordinal: 1, status: "failed", failureDetail });
    expect(classifyBotStatus(botActivity([failed, working]))).toBe("working");
  });

  it("opens the turn that asks, not work set aside in the same thread", () => {
    const threadId = ThreadId.make("thread:work");
    const waits = botRuntimeWaits(
      [shell({ id: threadId, hasPendingApprovals: true })],
      EnvironmentId.make("env-1"),
    );
    const aside = task({ ordinal: 1, status: "queued", threadId });
    const asks = task({ ordinal: 2, status: "active", threadId });
    expect(botActivity([aside, asks], waits).pending?.id).toBe(asks.id);
  });

  it("surfaces approval waits from standalone look-around scan shells even with no tasks", () => {
    const envId = EnvironmentId.make("env-1");
    const botId = BotId.make("bot:a");
    const scanShell = shell({
      id: ThreadId.make("thread:scan-1"),
      botId,
      hasPendingApprovals: true,
      latestRun: { status: "running" } as BotWaitShell["latestRun"],
    });
    const waits = botRuntimeWaits([scanShell], envId);
    const activity = botActivity([], waits, botId);
    expect(activity.working).toBe(true);
    expect(activity.needsApproval).toBe(true);
    expect(activity.pendingPermission).toBe(true);
    expect(activity.standaloneWait?.id).toBe(scanShell.id);
  });

  it("surfaces standalone waits alongside unrelated bot tasks without affecting other bots", () => {
    const envId = EnvironmentId.make("env-1");
    const botA = BotId.make("bot:a");
    const botB = BotId.make("bot:b");
    const scanA = shell({
      id: ThreadId.make("thread:scan-a"),
      botId: botA,
      hasPendingApprovals: true,
    });
    const scanB = shell({
      id: ThreadId.make("thread:scan-b"),
      botId: botB,
      hasPendingUserInput: true,
    });
    const waits = botRuntimeWaits([scanA, scanB], envId);
    const activityA = botActivity(
      [task({ ordinal: 1, botId: botA, threadId: ThreadId.make("thread:task-a") })],
      waits,
    );
    expect(activityA.needsApproval).toBe(true);
    expect(activityA.pendingPermission).toBe(true);
    expect(activityA.standaloneWaits.map((entry) => entry.id)).toEqual([scanA.id]);

    const activityB = botActivity([], waits, botB);
    expect(activityB.needsApproval).toBe(false);
    expect(activityB.pendingPermission).toBe(false);
    expect(activityB.working).toBe(true);
    expect(activityB.standaloneWait?.id).toBe(scanB.id);
  });

  it("ignores terminal, archived, and deleted shells in botRuntimeWaits", () => {
    const envId = EnvironmentId.make("env-1");
    const waits = botRuntimeWaits(
      [
        shell({
          id: ThreadId.make("thread:done"),
          hasPendingApprovals: true,
          latestRun: { status: "completed" } as BotWaitShell["latestRun"],
        }),
        shell({
          id: ThreadId.make("thread:archived"),
          hasPendingApprovals: true,
          archivedAt: "2026-06-01T09:00:00.000Z",
        }),
        shell({
          id: ThreadId.make("thread:deleted"),
          hasPendingApprovals: true,
          deletedAt: "2026-06-01T09:00:00.000Z",
        }),
      ],
      envId,
    );
    expect(waits.size).toBe(0);
  });
});

describe("botStandaloneScanShells", () => {
  it("excludes task threads and sorts waiting/active scans ahead of recent finished ones", () => {
    const envId = EnvironmentId.make("env-1");
    const botId = BotId.make("bot:a");
    const taskThreadId = ThreadId.make("thread:task");
    const finished = shell({
      id: ThreadId.make("thread:scan-finished"),
      latestRun: { status: "interrupted" } as BotWaitShell["latestRun"],
      updatedAt: "2026-06-01T12:00:00.000Z",
    });
    const active = shell({
      id: ThreadId.make("thread:scan-active"),
      latestRun: { status: "running" } as BotWaitShell["latestRun"],
      updatedAt: "2026-06-01T10:00:00.000Z",
    });
    const waiting = shell({
      id: ThreadId.make("thread:scan-waiting"),
      hasPendingApprovals: true,
      latestRun: { status: "waiting" } as BotWaitShell["latestRun"],
      updatedAt: "2026-06-01T09:00:00.000Z",
    });
    const ownedByTask = shell({
      id: taskThreadId,
      hasPendingApprovals: true,
    });
    const ordered = botStandaloneScanShells(
      [finished, active, ownedByTask, waiting],
      [{ threadId: taskThreadId }],
      envId,
      { botId },
    );
    expect(ordered.map((entry) => entry.id)).toEqual([waiting.id, active.id, finished.id]);
    const activeOnly = botStandaloneScanShells(
      [finished, active, ownedByTask, waiting],
      [{ threadId: taskThreadId }],
      envId,
      { botId, includeInactive: false },
    );
    expect(activeOnly.map((entry) => entry.id)).toEqual([waiting.id, active.id]);
  });

  it("leaves out a helper, whose bot is the one that needs the owner", () => {
    const envId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread:bot");
    const working = task({ ordinal: 1, status: "active", threadId });
    const shells = [
      shell({
        id: threadId,
        // The bot's own run is over until its helper wakes it.
        latestRun: { status: "completed" } as BotWaitShell["latestRun"],
        pendingSubagentRequest: "approval",
      }),
      shell({
        id: ThreadId.make("thread:helper"),
        hasPendingApprovals: true,
        lineage: {
          parentThreadId: threadId,
          relationshipToParent: "subagent",
          rootThreadId: threadId,
        },
      }),
    ];
    expect(botStandaloneScanShells(shells, [working], envId)).toEqual([]);
    const activity = botActivity([working], botRuntimeWaits(shells, envId));
    expect(activity.pending?.id).toBe(working.id);
    expect(activity.pendingPermission).toBe(true);
    expect(activity.standaloneWaits).toEqual([]);
  });

  it("still tells what a helper needs once the task that called it is over", () => {
    const envId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread:bot");
    const waits = botRuntimeWaits(
      [
        shell({
          id: threadId,
          latestRun: { status: "completed" } as BotWaitShell["latestRun"],
          pendingSubagentRequest: "approval",
        }),
      ],
      envId,
    );
    const activity = botActivity([task({ ordinal: 1, status: "done", threadId })], waits);
    expect(activity.needsApproval).toBe(true);
    expect(activity.pending).toBeNull();
    expect(activity.standaloneWait?.id).toBe(threadId);
  });
});

describe("draft keys", () => {
  it("reply keys never collide with chat or task keys, even across environments", () => {
    const chat = botComposerDraftKey("env1", "bot1", "chat");
    const taskKey = botComposerDraftKey("env1", "bot1", "task");
    const reply = botComposerReplyKey("env1", "bot1", "task-one");
    const otherEnv = botComposerReplyKey("env2", "bot1", "task-one");
    expect(new Set([chat, taskKey, reply, otherEnv]).size).toBe(4);
  });
});
