import { threadKey } from "@stego-dev/client-runtime/state/entities";
import type { EnvironmentProject } from "@stego-dev/client-runtime/state/shell";
import type {
  ThreadRunSummary,
  ThreadRuntimeSummary,
} from "@stego-dev/client-runtime/state/models";
import {
  BOT_LOOK_AROUND_DEFAULT,
  BotId,
  BotSuggestionId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type Bot,
  type BotSuggestion,
  type BotTask,
} from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import type { Thread } from "../../types";
import { buildAgentInboxGroups, type AgentInboxEntry } from "./AgentInbox.logic";

const environmentId = EnvironmentId.make("env-local");
const projectId = ProjectId.make("project-main");
const providerInstanceId = ProviderInstanceId.make("codex-main");
const createdAt = "2026-01-01T09:00:00.000Z";

function project(): EnvironmentProject {
  return {
    id: projectId,
    environmentId,
    title: "Main project",
    workspaceRoot: "/work/main",
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt,
    updatedAt: createdAt,
    scripts: [],
  };
}

function runtime(status: ThreadRuntimeSummary["status"], updatedAt: string): ThreadRuntimeSummary {
  return {
    status,
    activeRunId: null,
    providerInstanceId,
    providerName: null,
    lastError: null,
    updatedAt,
  };
}

function run(
  suffix: string,
  status: ThreadRunSummary["status"],
  requestedAt: string,
  overrides: Partial<ThreadRunSummary> = {},
): ThreadRunSummary {
  return {
    runId: RunId.make(`run-${suffix}`),
    status,
    requestedAt,
    startedAt: requestedAt,
    completedAt: null,
    assistantMessageId: null,
    ...overrides,
  };
}

function thread(id: string, overrides: Partial<Thread> = {}): Thread {
  return makeThreadFixture({
    environmentId,
    id: ThreadId.make(id),
    projectId,
    providerInstanceId,
    title: id,
    ...overrides,
  });
}

function bot(id = "bot-main"): Bot {
  return {
    id: BotId.make(id),
    name: "Build bot",
    purpose: "Build things",
    avatarSeed: "seed",
    avatarHue: 240,
    projectId,
    role: "teammate",
    modelSelection: null,
    reviewModelSelection: null,
    planGate: false,
    reviewGate: false,
    runtimeMode: "full-access",
    lookAround: BOT_LOOK_AROUND_DEFAULT,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
  };
}

function task(id: string, overrides: Partial<BotTask> = {}): BotTask {
  return {
    id: BotTaskId.make(id),
    botId: BotId.make("bot-main"),
    ordinal: 1,
    prompt: `Prompt for ${id}`,
    status: "queued",
    threadId: null,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind: "task",
    replyExcerpt: null,
    failureDetail: null,
    reviewRound: 0,
    createdAt,
    startedAt: null,
    completedAt: null,
    ...overrides,
  };
}

function build(input: {
  readonly threads?: ReadonlyArray<Thread>;
  readonly bots?: ReadonlyArray<Bot>;
  readonly tasks?: ReadonlyArray<BotTask>;
  readonly suggestions?: ReadonlyArray<BotSuggestion>;
  readonly delegatedUnderParent?: ReadonlySet<string>;
}) {
  return buildAgentInboxGroups({
    threads: input.threads ?? [],
    projects: [project()],
    botSnapshots: [
      {
        environmentId,
        bots: input.bots ?? [],
        tasks: input.tasks ?? [],
        suggestions: input.suggestions ?? [],
      },
    ],
    providers: new Map([
      [
        environmentId,
        new Map([
          [
            String(providerInstanceId),
            { driverKind: ProviderDriverKind.make("codex"), displayName: "Codex main" },
          ],
        ]),
      ],
    ]),
    environmentLabels: new Map(),
    delegatedUnderParent: input.delegatedUnderParent ?? new Set(),
  });
}

const entryIds = (entries: ReadonlyArray<AgentInboxEntry>) => entries.map((entry) => entry.id);
const botTaskIds = (entries: ReadonlyArray<AgentInboxEntry>) =>
  entries.flatMap((entry) => (entry.kind === "bot-task" ? [entry.taskId] : []));
const botTaskStates = (entries: ReadonlyArray<AgentInboxEntry>) =>
  entries.flatMap((entry) =>
    entry.kind === "bot-task" ? [[entry.state, entry.taskId] as const] : [],
  );

describe("buildAgentInboxGroups", () => {
  it("groups approval and answer rows, then what a bot wants to keep, before active and queued code threads", () => {
    const approval = thread("thread-approval", {
      hasPendingApprovals: true,
      latestRun: run("approval", "waiting", "2026-01-01T10:00:00.000Z"),
    });
    const answer = thread("thread-answer", {
      hasPendingUserInput: true,
      latestRun: run("answer", "waiting", "2026-01-01T10:05:00.000Z"),
    });
    const active = thread("thread-active", {
      runtime: runtime("running", "2026-01-01T11:00:00.000Z"),
      latestRun: run("active", "running", "2026-01-01T11:00:00.000Z"),
    });
    const queued = thread("thread-queued", {
      runtime: runtime("queued", "2026-01-01T09:30:00.000Z"),
      latestRun: run("queued", "queued", "2026-01-01T09:30:00.000Z"),
    });
    const idle = thread("thread-idle", {
      runtime: runtime("idle", "2026-01-01T12:00:00.000Z"),
    });

    const learn: BotSuggestion = {
      id: BotSuggestionId.make("suggestion-learn"),
      botId: BotId.make("bot-main"),
      title: "Answers stay short",
      why: "The owner said so.",
      ask: "Answers stay short",
      link: null,
      learn: { file: "memory", before: null, after: "Answers stay short", forTaskId: null },
      status: "pending",
      createdAt: "2026-01-01T12:00:00.000Z",
      decidedAt: null,
    };

    const groups = build({
      threads: [idle, queued, active, answer, approval],
      bots: [bot()],
      suggestions: [learn],
    });

    expect(groups.needsYou.map((entry) => [entry.state, entry.title])).toEqual([
      ["approval", "thread-approval"],
      ["answer", "thread-answer"],
      ["approval", "Build bot"],
    ]);
    expect(groups.active.map((entry) => [entry.state, entry.title])).toEqual([
      ["working", "thread-active"],
      ["queued", "thread-queued"],
    ]);
    expect(groups.needsYou[0]).toMatchObject({
      context: "Main project",
      providerName: "Codex main",
    });
    expect(groups.attentionCount).toBe(3);
    expect(groups.totalCount).toBe(5);
  });

  it("treats a settled actionable plan as approval work", () => {
    const planReady = thread("thread-plan", {
      interactionMode: "plan",
      hasActionableProposedPlan: true,
      runtime: runtime("idle", "2026-01-01T10:00:00.000Z"),
      latestRun: run("plan", "completed", "2026-01-01T10:00:00.000Z", {
        completedAt: "2026-01-01T10:10:00.000Z",
      }),
    });

    const groups = build({ threads: [planReady] });

    expect(groups.needsYou).toHaveLength(1);
    expect(groups.needsYou[0]?.state).toBe("approval");
  });

  it("deduplicates backing bot threads while listing bot approval, active, and queued tasks", () => {
    const approvalThreadId = ThreadId.make("bot-approval-thread");
    const activeThreadId = ThreadId.make("bot-active-thread");
    const approvalBacking = thread("bot-approval-thread", {
      botId: BotId.make("bot-main"),
      runtime: runtime("waiting", "2026-01-01T10:00:00.000Z"),
    });
    const activeBacking = thread("bot-active-thread", {
      botId: BotId.make("bot-main"),
      runtime: runtime("running", "2026-01-01T10:00:00.000Z"),
    });
    const approvalTask = task("task-approval", {
      ordinal: 1,
      status: "awaiting_approval",
      threadId: approvalThreadId,
    });
    const activeTask = task("task-active", {
      ordinal: 2,
      status: "active",
      threadId: activeThreadId,
      startedAt: "2026-01-01T11:00:00.000Z",
    });
    const queuedTask = task("task-queued", { ordinal: 3, status: "queued" });

    const groups = build({
      threads: [approvalBacking, activeBacking],
      bots: [bot()],
      tasks: [queuedTask, activeTask, approvalTask],
    });

    expect(botTaskIds(groups.needsYou)).toEqual([approvalTask.id]);
    expect(botTaskStates(groups.active)).toEqual([
      ["working", activeTask.id],
      ["queued", queuedTask.id],
    ]);
    expect(
      [...groups.needsYou, ...groups.active].every(
        (entry) => entry.kind !== "thread" || !entry.id.includes("bot-approval-thread"),
      ),
    ).toBe(true);
    expect(groups.needsYou[0]).toMatchObject({ context: "Build bot" });
  });

  it("promotes an active bot task waiting in its backing thread to an answer row", () => {
    const backingThreadId = ThreadId.make("bot-waiting-thread");
    const backing = thread("bot-waiting-thread", {
      botId: BotId.make("bot-main"),
      hasPendingUserInput: true,
      runtime: runtime("running", "2026-01-01T10:00:00.000Z"),
      latestRun: run("bot-waiting", "running", "2026-01-01T10:00:00.000Z"),
    });
    const waitingTask = task("task-waiting", {
      status: "active",
      threadId: backingThreadId,
      startedAt: "2026-01-01T10:00:00.000Z",
    });

    const groups = build({ threads: [backing], bots: [bot()], tasks: [waitingTask] });

    expect(botTaskIds(groups.needsYou)).toEqual([waitingTask.id]);
    expect(groups.needsYou[0]?.state).toBe("answer");
    expect(groups.active).toEqual([]);
  });

  it("asks once for a helper's permission, however many turns its chat has", () => {
    const threadId = ThreadId.make("bot-chat-thread");
    const chat = thread("bot-chat-thread", {
      botId: BotId.make("bot-main"),
      latestRun: run("chat", "completed", "2026-01-01T12:00:00.000Z"),
      pendingSubagentRequest: "approval",
    });
    const waitingIn = (...statuses: ReadonlyArray<BotTask["status"]>) => {
      const tasks = statuses.map((status, index) =>
        task(`task-${index}`, { ordinal: index, kind: "chat", status, threadId }),
      );
      return botTaskStates(build({ threads: [chat], bots: [bot()], tasks }).needsYou);
    };

    expect(waitingIn("done", "active", "done")).toEqual([["approval", "task-1"]]);
    // A helper can go on after its bot has answered.
    expect(waitingIn("done", "done", "done")).toEqual([["approval", "task-2"]]);
  });

  it("uses the shared bot answer tracking instead of counting answered questions", () => {
    const question = task("task-question", {
      ordinal: 1,
      status: "done",
      outcome: "needs_input",
      completedAt: "2026-01-01T10:00:00.000Z",
    });
    const answer = task("task-answer", {
      ordinal: 2,
      status: "queued",
      replyToTaskId: question.id,
    });
    const unanswered = task("task-unanswered", {
      ordinal: 3,
      status: "done",
      outcome: "needs_input",
      completedAt: "2026-01-01T10:05:00.000Z",
    });

    const groups = build({ bots: [bot()], tasks: [unanswered, answer, question] });

    expect(botTaskIds(groups.needsYou)).toEqual([unanswered.id]);
    expect(botTaskIds(groups.active)).toEqual([answer.id]);
  });

  it("hides archived, deleted, non-listed, and visibly delegated code threads", () => {
    const parent = thread("thread-parent", {
      runtime: runtime("running", "2026-01-01T10:00:00.000Z"),
    });
    const delegatedChild = thread("thread-delegated-child", {
      runtime: runtime("running", "2026-01-01T10:00:00.000Z"),
      delegatedFrom: {
        environmentId,
        threadId: parent.id,
        title: parent.title,
      },
    });
    const subagent = thread("thread-subagent", {
      runtime: runtime("running", "2026-01-01T10:00:00.000Z"),
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "subagent",
      },
    });
    const archived = thread("thread-archived", {
      archivedAt: "2026-01-01T11:00:00.000Z",
      runtime: runtime("running", "2026-01-01T10:00:00.000Z"),
    });
    const deleted = thread("thread-deleted", {
      deletedAt: "2026-01-01T11:00:00.000Z",
      runtime: runtime("running", "2026-01-01T10:00:00.000Z"),
    });

    const groups = build({
      threads: [deleted, archived, subagent, delegatedChild, parent],
      delegatedUnderParent: new Set([threadKey({ environmentId, threadId: delegatedChild.id })]),
    });

    expect(entryIds(groups.active)).toEqual([
      `thread:${JSON.stringify([environmentId, parent.id])}`,
    ]);
  });

  it("stays empty when there are no bots or active code work", () => {
    const groups = build({ threads: [thread("thread-idle")] });

    expect(groups.needsYou).toEqual([]);
    expect(groups.active).toEqual([]);
    expect(groups.attentionCount).toBe(0);
    expect(groups.totalCount).toBe(0);
  });
});
