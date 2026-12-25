import {
  BOT_LOOK_AROUND_DEFAULT,
  BotId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type Bot,
  type BotTask,
} from "@stego-dev/contracts";
import { expect, it } from "vite-plus/test";

import type { BotWaitShell } from "~/state/bots";
import { buildHomeBoard } from "./BotsHome.logic";

const environmentId = EnvironmentId.make("env-1");
const createdAt = "2026-01-01T00:00:00.000Z";
const bot: Bot = {
  id: BotId.make("bot:ada"),
  name: "Ada",
  purpose: "Leads the work",
  avatarSeed: "ada",
  avatarHue: 210,
  projectId: ProjectId.make("project-1"),
  role: "master",
  modelSelection: null,
  planGate: false,
  reviewGate: false,
  runtimeMode: "full-access",
  lookAround: BOT_LOOK_AROUND_DEFAULT,
  createdAt,
  updatedAt: createdAt,
  archivedAt: null,
};

function task(ordinal: number, threadId: ThreadId, status: BotTask["status"]): BotTask {
  return {
    id: BotTaskId.make(`task:${ordinal}`),
    botId: bot.id,
    ordinal,
    prompt: `Request ${ordinal}`,
    status,
    threadId,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind: "chat",
    replyExcerpt: null,
    failureDetail: null,
    reviewRound: 0,
    createdAt,
    startedAt: createdAt,
    completedAt: null,
  };
}

function shell(id: ThreadId, overrides: Partial<BotWaitShell>): BotWaitShell {
  return {
    id,
    environmentId,
    botId: bot.id,
    title: bot.name,
    latestRun: { status: "completed" } as BotWaitShell["latestRun"],
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

it("gives every wait one row: its running task, or the bot itself when none runs there", () => {
  const chat = ThreadId.make("thread:chat");
  const work = ThreadId.make("thread:work");
  const scan = ThreadId.make("thread:scan");

  const board = buildHomeBoard({
    bots: [bot],
    tasks: [
      task(1, chat, "done"),
      task(2, chat, "done"),
      task(3, work, "done"),
      task(4, work, "active"),
    ],
    suggestions: [],
    shells: [
      shell(chat, { pendingSubagentRequest: "approval" }),
      shell(work, { pendingSubagentRequest: "approval" }),
      shell(scan, { title: "Ada: looking around", pendingSubagentRequest: "user_input" }),
    ],
    swarms: [],
    environmentId,
  });

  expect(
    board.attention.map((row) => [row.key, row.kind, "title" in row ? row.title : undefined]),
  ).toEqual([
    ["task:4", "permission", "Request 4"],
    [chat, "permission", "Ada"],
    [scan, "input", null],
  ]);
  expect(board.working).toEqual([]);
});
