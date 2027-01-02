import {
  BotId,
  BotTaskId,
  ThreadId,
  type Bot,
  type BotTask,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
} from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { BotOutgoing } from "~/state/bots";
import {
  answeredTask,
  buildBotConversation,
  partsAtWork,
  taskHelpers,
  taskRuns,
  withModelNames,
} from "./BotConversation.logic";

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

    // A review that waits for an account is beside the work it is about, and still in front.
    const review = row("review", 1, {
      kind: "review",
      status: "queued",
      completedAt: null,
      failureDetail: { class: "usage_limit", message: "", code: null, retryable: true },
    });
    expect(keys([review, next], []).waiting).toEqual(["next"]);

    // Work whose rest comes later stays where it began, and holds up nothing.
    const aside = row("aside", 0, {
      status: "queued",
      completedAt: null,
      failureDetail: { class: "unknown", message: "", code: "waits_until", retryable: true },
      outcomeDetail: {
        outcome: "completed_unverified",
        summary: "Half of it.",
        verification: null,
        remainingRisks: null,
      },
    });
    expect(keys([aside, running, next], []).shown).toEqual(["aside", "running"]);
    expect(buildBotConversation([aside, next], []).starting?.id).toBe(next.id);
    // Once its time has come it is in front again, also where no account has room for it.
    const held = { ...aside, failureDetail: review.failureDetail };
    expect(keys([held, next], []).waiting).toEqual(["next"]);
  });

  it("puts what the owner says first in line, and turns in the order they ran", () => {
    const queued = { status: "queued", completedAt: null } as const;
    const running = row("running", 1, { status: "active", completedAt: null });
    const report = row("report", 2, {
      ...queued,
      kind: "task",
      reportForTaskId: BotTaskId.make("part"),
    });
    const assigned = row("assigned", 3, {
      ...queued,
      kind: "chat",
      delegatedByTaskId: BotTaskId.make("above"),
    });
    const word = row("word", 4, queued);
    expect(keys([running, report, assigned, word], []).waiting).toEqual([
      "word",
      "report",
      "assigned",
    ]);
    const ran = { ...report, status: "done", startedAt: "2026-12-23T09:20:00.000Z" } as const;
    const said = { ...word, status: "done", startedAt: "2026-12-23T09:10:00.000Z" } as const;
    expect(keys([ran, said], []).shown).toEqual(["word", "report"]);
  });
});

describe("partsAtWork", () => {
  it("counts the bots that Stop reaches, also further down, and for the leader only its own turn", () => {
    const of = (bot: string) => ({ botId: BotId.make(bot) });
    const by = (id: string) => ({ delegatedByTaskId: BotTaskId.make(id) });
    const open = { status: "active", completedAt: null } as const;
    const first = row("first", 1, by("request"));
    const turn = row("turn", 2, {
      ...open,
      continuesTaskId: first.id,
      reportForTaskId: BotTaskId.make("page"),
    });
    const tasks = [
      row("request", 1, of("leader")),
      first,
      turn,
      row("page", 1, { ...of("screens"), ...by("first") }),
      row("form", 2, { ...of("screens"), ...by("first"), ...open }),
      row("icon", 1, { ...of("icons"), ...by("form"), ...open }),
      row("other", 1, { ...of("api"), ...by("elsewhere"), ...open }),
      row("word", 2, { ...of("leader"), ...open, reportForTaskId: turn.id, interim: true }),
    ];
    const bot = (id: string, role: Bot["role"]) => ({ id: BotId.make(id), role }) as Bot;
    expect(partsAtWork(bot("bot-1", "master"), turn, tasks)).toBe(2);
    expect(partsAtWork(bot("bot-1", "master"), first, tasks)).toBe(0);
    expect(partsAtWork(bot("leader", "chief"), tasks.at(-1)!, tasks)).toBe(0);
  });
});

describe("answeredTask", () => {
  const answered = (...args: Parameters<typeof buildBotConversation>) =>
    answeredTask(buildBotConversation(...args), args[0])?.id ?? null;

  it("is the bot's last answer, until the owner writes on or stops the bot", () => {
    const answer = row("answer", 1);
    const takenBack = row("taken-back", 2, { status: "cancelled" });
    const review = row("review", 3, { kind: "review" });
    expect(answered([answer, takenBack, review], [])).toBe("answer");
    expect(answered([answer], [sent("hello")])).toBeNull();
    expect(answered([answer], [sent("hello", { status: "failed" })])).toBeNull();
    const stopped = { status: "cancelled", threadId: ThreadId.make("thread-1") } as const;
    expect(answered([answer, row("stopped", 2, stopped)], [])).toBeNull();
    expect(answered([answer, row("running", 2, { status: "active" })], [])).toBeNull();
  });

  it("waits for the parts that other bots still work on", () => {
    const answer = row("answer", 1);
    const part = (status: BotTask["status"]) =>
      row("part", 1, { botId: BotId.make("bot-2"), status, delegatedByTaskId: answer.id });
    const conversation = buildBotConversation([answer], []);
    expect(answeredTask(conversation, [answer, part("reviewing")])).toBeNull();
    expect(answeredTask(conversation, [answer, part("done")])?.id).toBe("answer");
  });
});

describe("work shared with helpers", () => {
  const run = (id: string, userMessageId: string) => ({ id, userMessageId }) as OrchestrationV2Run;
  const wake = (id: string, parentRunId: string) =>
    ({ id, delegatedCompletion: { parentRunId } }) as OrchestrationV2ConversationMessage;
  const helper = (id: string, overrides: Partial<Record<keyof OrchestrationV2Subagent, unknown>>) =>
    ({
      id,
      runId: "run-asked",
      origin: "app_owned",
      status: "completed",
      childThreadId: `thread-${id}`,
      ...overrides,
    }) as OrchestrationV2Subagent;

  const runs = [
    run("run-asked", "bot-task-message:task-1"),
    run("run-woken", "wake-1"),
    run("run-woken-again", "wake-2"),
    run("run-other", "bot-task-message:task-2"),
    run("run-other-woken", "wake-3"),
  ];
  const messages = [
    wake("wake-1", "run-asked"),
    wake("wake-2", "run-woken"),
    wake("wake-3", "run-other"),
  ];

  it("counts every run a finished helper wakes to the task that asked for the help", () => {
    const idsOf = (taskId: string) => taskRuns(runs, taskId, messages).map(({ id }) => id);
    expect(idsOf("task-1")).toEqual(["run-asked", "run-woken", "run-woken-again"]);
    expect(idsOf("task-2")).toEqual(["run-other", "run-other-woken"]);
  });

  it("lists each of the task's helpers once, as it stands now", () => {
    const subagents = [
      helper("typos", {}),
      helper("provider's own", { origin: "provider_native" }),
      helper("another task's", { runId: "run-other" }),
      helper("on a linked machine", { childThreadId: null }),
      helper("typos, asked again", {
        runId: "run-woken",
        status: "running",
        childThreadId: "thread-typos",
      }),
    ];
    expect(taskHelpers({ runs, messages, subagents }, "task-1").map(({ id }) => id)).toEqual([
      "typos, asked again",
      "on a linked machine",
    ]);
  });
});

describe("withModelNames", () => {
  it("names every picked model, also one whose id begins like another's", () => {
    expect(
      withModelNames(
        "model:claudeAgent/claude-opus-4 writes, model:claudeAgent/claude-opus-4-6 checks.",
      ),
    ).toBe("Claude Opus 4 writes, Claude Opus 4.6 checks.");
  });
});
