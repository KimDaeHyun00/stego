import { BotId, BotTaskId, type BotTask } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { BotOutgoing } from "~/state/bots";
import { buildBotConversation } from "./BotConversation.logic";

const at = "2026-12-23T09:00:00.000Z";

function row(id: string, ordinal: number, overrides: Partial<BotTask> = {}): BotTask {
  return {
    id: BotTaskId.make(id),
    botId: BotId.make("bot-1"),
    ordinal,
    prompt: id,
    status: "done",
    threadId: null,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind: "chat",
    replyExcerpt: null,
    failureDetail: null,
    reviewRound: 0,
    createdAt: at,
    startedAt: null,
    completedAt: at,
    ...overrides,
  };
}

function sent(key: string, overrides: Partial<BotOutgoing> = {}): BotOutgoing {
  return {
    key,
    text: key,
    prompt: key,
    kind: "chat",
    attachments: [],
    replyToTaskId: null,
    createdAt: at,
    afterOrdinal: 1,
    status: "sending",
    taskId: null,
    failure: null,
    unconfirmed: false,
    ...overrides,
  };
}

function keys(...args: Parameters<typeof buildBotConversation>) {
  const { items, waiting } = buildBotConversation(...args);
  return {
    shown: items.map((item) =>
      item.type === "exchange"
        ? item.exchange.key
        : item.type === "swarm"
          ? item.swarm.id
          : item.review.id,
    ),
    waiting: waiting.map((exchange) => exchange.key),
  };
}

describe("buildBotConversation", () => {
  it("shows every message once, before and after the server has a row for it", () => {
    const before = [row("earlier", 1)];
    const accepted = sent("hello", { status: "sent", taskId: BotTaskId.make("task-2") });
    // The server's answer can arrive ahead of the row it names.
    expect(keys(before, [accepted]).shown).toEqual(["earlier", "hello"]);
    const after = [...before, row("task-2", 2, { prompt: "hello" })];
    expect(keys(after, [accepted]).shown).toEqual(["earlier", "hello"]);
  });

  it("settles a message whose answer was lost on the row it became, never one that was refused", () => {
    const tasks = [row("earlier", 1), row("task-2", 2, { prompt: "hello" })];
    const lost = sent("hello", { status: "failed", unconfirmed: true });
    expect(keys(tasks, [lost]).shown).toEqual(["earlier", "hello"]);
    const refused = sent("hello", { status: "failed" });
    expect(keys(tasks, [refused]).shown).toEqual(["earlier", "task-2", "hello"]);
  });

  it("keeps messages in line behind running work, and all of them while the bot is archived", () => {
    const next = row("next", 2, { status: "queued", completedAt: null });
    const running = row("running", 1, { status: "active", completedAt: null });
    expect(keys([running, next], [])).toEqual({ shown: ["running"], waiting: ["next"] });
    expect(keys([row("earlier", 1), next], [])).toEqual({
      shown: ["earlier", "next"],
      waiting: [],
    });
    expect(keys([row("earlier", 1), next], [], true)).toEqual({
      shown: ["earlier"],
      waiting: ["next"],
    });
    expect(buildBotConversation([running, next], []).starting).toBeNull();
    expect(buildBotConversation([row("earlier", 1), next], []).starting?.id).toBe(next.id);
  });
});
