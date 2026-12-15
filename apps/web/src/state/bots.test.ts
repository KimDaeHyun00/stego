import { BotId, BotTaskId, type BotTask } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { botActivity, botComposerDraftKey, botComposerReplyKey, pendingBotRequests } from "./bots";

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

  it("several outstanding questions stay independently open", () => {
    const first = task({ ordinal: 1, status: "done", outcome: "needs_input" });
    const second = task({ ordinal: 2, status: "done", outcome: "needs_input" });
    const answer = task({ ordinal: 3, status: "done", replyToTaskId: first.id });
    expect(pendingBotRequests([first, second, answer]).map((t) => t.id)).toEqual([second.id]);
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
