import * as DateTime from "effect/DateTime";
import {
  BotId,
  BotRoutineId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type Bot,
  type BotRoutine,
  type BotTask,
  type ScopedThreadRef,
} from "@stego-dev/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { BotConversation } from "./BotConversation";
import { buildBotConversation } from "./BotConversation.logic";

const environmentId = EnvironmentId.make("env-test");
const botId = BotId.make("bot-routine");
const workThreadId = ThreadId.make("thread-work");
const reviewThreadId = ThreadId.make("thread-review");

const state = vi.hoisted(() => ({
  projections: new Map<string, unknown>(),
  shells: new Map<string, unknown>(),
}));

vi.mock("@tanstack/react-router", async (original) => await original());

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: () => null,
}));

vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  return {
    ...original,
    serverEnvironment: {
      ...original.serverEnvironment,
      configValueAtom: () => ({ atomKey: "config" }),
    },
  };
});

vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));

vi.mock("./BotAttachments", () => ({
  BotQuestionAttachments: () => null,
}));

vi.mock("./useServerTimeZone", () => ({ useServerTimeZone: () => null }));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => () => Promise.resolve({ _tag: "Success", value: undefined }),
}));

vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => () => Promise.resolve({ _tag: "Success", value: undefined }),
}));

vi.mock("~/state/threads", () => ({
  threadEnvironment: {
    respondToApproval: {},
    respondToUserInput: {},
    dismissUserInput: {},
  },
}));

vi.mock("~/state/entities", () => ({
  useProject: () => null,
  useQuietThreadProjection: (threadRef: ScopedThreadRef | null) =>
    threadRef === null ? null : (state.projections.get(threadRef.threadId) ?? null),
  useQuietThreadShell: (threadRef: ScopedThreadRef | null) =>
    threadRef === null ? null : (state.shells.get(threadRef.threadId) ?? null),
  useTimelineVisibleTurnItems: () => [],
  useAssistantMessageText: () => null,
}));

vi.mock("~/state/linkedThreadView", () => ({
  useLinkedThreadOpener: () => null,
}));

vi.mock("~/hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@stego-dev/contracts/settings");
  return {
    useClientSettings: <T,>(selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => T) =>
      selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS,
    useEnvironmentSettings: () => null,
  };
});

vi.mock("../ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div data-testid="bot-markdown">{text}</div>,
}));

vi.mock("../chat/ComposerPendingApprovalActions", () => ({
  ComposerPendingApprovalActions: ({ requestId }: { readonly requestId: string }) => (
    <button type="button" data-testid={`approval-action-${requestId}`}>
      Approve
    </button>
  ),
}));

vi.mock("../chat/ChildThreadApprovals", () => ({
  ChildThreadApprovals: () => null,
}));

vi.mock("../chat/ComposerPendingUserInputPanel", () => ({
  ComposerPendingUserInputPanel: () => null,
}));

vi.mock("../chat/ComposerPrimaryActions", () => ({
  ComposerPrimaryActions: () => null,
}));

const bot: Bot = {
  id: botId,
  name: "Routine",
  purpose: "Test assistant",
  avatarSeed: botId,
  avatarHue: 210,
  projectId: ProjectId.make("project-test"),
  role: "teammate",
  modelSelection: null,
  planGate: false,
  reviewGate: false,
  runtimeMode: "full-access",
  lookAround: {
    enabled: false,
    every: "every-4h",
    weekdaysOnly: true,
    focus: "",
    lastRunAt: null,
    nextRunAt: null,
  },
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
};

function makeTask(overrides: Partial<BotTask> & { readonly id: BotTask["id"] }): BotTask {
  return {
    botId,
    ordinal: 1,
    prompt: "Reply with ROUTINE041_OK only.",
    status: "done",
    threadId: null,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind: "task",
    reviewRound: 0,
    replyExcerpt: null,
    failureDetail: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    startedAt: "2026-01-01T00:00:00.000Z",
    completedAt: "2026-01-01T00:01:00.000Z",
    ...overrides,
  };
}

function makeApprovalProjection(input: {
  readonly threadId: ThreadId;
  readonly taskId: string;
  readonly runId: string;
  readonly requestId: string;
  /** The step of the tool that asks: engines file both of these as a "command". */
  readonly toolType: "command_execution" | "web_search";
  readonly detail: string;
  /** The run a server restart cut off; the request then comes from the one that carries on. */
  readonly cutOffRunId?: string;
}) {
  return {
    projection: {
      thread: { id: input.threadId },
      runs:
        input.cutOffRunId === undefined
          ? [
              {
                id: input.runId,
                userMessageId: `bot-task-message:${input.taskId}`,
                status: "waiting",
              },
            ]
          : [
              {
                id: input.cutOffRunId,
                userMessageId: `bot-task-message:${input.taskId}`,
                status: "cancelled",
              },
              {
                id: input.runId,
                userMessageId: `message:restart-continuation:${input.cutOffRunId}`,
                restartContinuationOfRunId: input.cutOffRunId,
                status: "waiting",
              },
            ],
      nodes: [
        {
          id: `node:${input.requestId}`,
          runId: input.runId,
        },
      ],
      turnItems: [
        {
          id: `item:tool:${input.requestId}`,
          runId: input.runId,
          type: input.toolType,
          nativeItemRef: { nativeId: input.requestId },
          status: "running",
        },
        {
          id: `item:${input.requestId}`,
          runId: input.runId,
          type: "approval_request",
          requestId: input.requestId,
          nativeItemRef: { nativeId: input.requestId },
          status: "pending",
          prompt: input.detail,
        },
      ],
      runtimeRequests: [
        {
          id: input.requestId,
          nodeId: `node:${input.requestId}`,
          kind: "command",
          status: "pending",
          createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
          responseCapability: { type: "live" },
        },
      ],
      messages: [],
      subagents: [],
    },
  };
}

async function mountConversation(
  tasks: ReadonlyArray<BotTask>,
  routines: ReadonlyArray<BotRoutine> = [],
  roster: ReadonlyArray<Bot> = [],
  onStop?: (task: BotTask) => void,
  others: { readonly joined?: BotTask[]; readonly allTasks?: BotTask[] } = {},
) {
  await page.viewport(800, 800);
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider className="h-[700px] min-h-0 flex-col">
        <BotConversation
          bot={bot}
          conversation={buildBotConversation(tasks, [], false, others.joined)}
          tasks={tasks}
          allTasks={others.allTasks ?? []}
          environmentId={environmentId}
          routines={routines}
          roster={roster}
          onOpenRoutine={() => {}}
          onRetry={() => {}}
          onStop={onStop}
        />
      </SidebarProvider>
    ),
  });
  const botsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/bots",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([botsRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    disableGlobalCatchBoundary: true,
  });
  await router.load();
  return render(<RouterProvider router={router} />, { router: false });
}

describe("BotConversation review rendering", () => {
  it("groups review tasks under their parent task without rendering review prompts as user bubbles", async () => {
    state.projections.clear();
    const workTask = makeTask({
      id: BotTaskId.make("task-work"),
      ordinal: 1,
      prompt: "Reply with ROUTINE041_OK only.",
      status: "done",
      outcome: "verified",
      outcomeDetail: {
        outcome: "verified",
        summary: "Replied ROUTINE041_OK.",
        verification: "Matched exact output.",
        remainingRisks: null,
      },
    });
    const reviewRound1 = makeTask({
      id: BotTaskId.make("task-review-1"),
      ordinal: 2,
      kind: "review",
      reviewForTaskId: workTask.id,
      reviewRound: 0,
      prompt: "Review finished work you did not write. Internal reviewer instructions.",
      status: "done",
      outcome: "failed",
      outcomeDetail: {
        outcome: "failed",
        summary: "Missing verification details.",
        verification: null,
        remainingRisks: null,
      },
    });
    const reviewRound2 = makeTask({
      id: BotTaskId.make("task-review-2"),
      ordinal: 3,
      kind: "review",
      reviewForTaskId: workTask.id,
      reviewRound: 1,
      prompt: "Review finished work you did not write. Second round prompt.",
      status: "done",
      outcome: "verified",
      outcomeDetail: {
        outcome: "verified",
        summary: "Verified response-only routine.",
        verification: "Confirmed no unintended changes.",
        remainingRisks: null,
      },
    });

    await using screen = await mountConversation([workTask, reviewRound1, reviewRound2]);

    expect(screen.container.textContent).not.toContain("Review finished work you did not write");
    expect(screen.container.querySelectorAll(".bg-message")).toHaveLength(1);
    const parentRow = screen.container.querySelector('[data-bot-task-id="task-work"]');
    expect(parentRow).not.toBeNull();
    expect(parentRow?.textContent).toContain("Reply with ROUTINE041_OK only.");
    expect(parentRow?.querySelector('[data-bot-review-task-id="task-review-1"]')).not.toBeNull();
    expect(parentRow?.querySelector('[data-bot-review-task-id="task-review-2"]')).not.toBeNull();
    expect(parentRow?.textContent).toContain("Review round 1");
    expect(parentRow?.textContent).toContain("Sent back");
    expect(parentRow?.textContent).toContain("Missing verification details.");
    expect(parentRow?.textContent).toContain("Review round 2");
    expect(parentRow?.textContent).toContain("Passed");
    expect(parentRow?.textContent).toContain("Verified response-only routine.");
    expect(parentRow?.textContent).toContain("Verified: Confirmed no unintended changes.");
  });

  it("renders orphan review tasks as system review cards instead of user bubbles", async () => {
    state.projections.clear();
    const orphanReview = makeTask({
      id: BotTaskId.make("task-orphan-review"),
      ordinal: 5,
      kind: "review",
      reviewForTaskId: BotTaskId.make("missing-parent"),
      reviewRound: 0,
      prompt: "Review finished work you did not write. Orphan prompt.",
      status: "done",
      outcome: "verified",
      outcomeDetail: {
        outcome: "verified",
        summary: "Orphan review passed.",
        verification: "Checked directly.",
        remainingRisks: null,
      },
    });

    await using screen = await mountConversation([orphanReview]);

    expect(screen.container.querySelectorAll(".bg-message")).toHaveLength(0);
    expect(screen.container.textContent).not.toContain("Review finished work you did not write");
    const reviewCard = screen.container.querySelector(
      '[data-bot-review-task-id="task-orphan-review"]',
    );
    expect(reviewCard).not.toBeNull();
    expect(reviewCard?.textContent).toContain("Review round 1");
    expect(reviewCard?.textContent).toContain("Passed");
    expect(reviewCard?.textContent).toContain("Orphan review passed.");
  });

  it("keeps live RuntimeRequestCards visible for both active work tasks and active review tasks", async () => {
    state.projections.clear();
    const activeWork = makeTask({
      id: BotTaskId.make("task-active-work"),
      ordinal: 1,
      prompt: "Run the migration",
      status: "active",
      threadId: workThreadId,
      completedAt: null,
    });
    const activeReview = makeTask({
      id: BotTaskId.make("task-active-review"),
      ordinal: 2,
      kind: "review",
      reviewForTaskId: activeWork.id,
      reviewRound: 0,
      prompt: "Review finished work you did not write.",
      status: "active",
      threadId: reviewThreadId,
      completedAt: null,
    });

    state.projections.set(
      workThreadId,
      makeApprovalProjection({
        threadId: workThreadId,
        taskId: activeWork.id,
        cutOffRunId: "run-work-cut-off",
        runId: "run-work",
        requestId: "req-work",
        toolType: "command_execution",
        detail: "Approve work command",
      }),
    );
    state.projections.set(
      reviewThreadId,
      makeApprovalProjection({
        threadId: reviewThreadId,
        taskId: activeReview.id,
        runId: "run-review",
        requestId: "req-review",
        toolType: "web_search",
        detail: "Approve review page",
      }),
    );

    await using screen = await mountConversation([activeWork, activeReview]);

    await expect.element(screen.getByTestId("approval-action-req-work")).toBeVisible();
    await expect.element(screen.getByTestId("approval-action-req-review")).toBeVisible();
    await expect.element(screen.getByText("Routine wants to run a command")).toBeVisible();
    await expect.element(screen.getByText("Routine needs your permission")).toBeVisible();
    expect(screen.container.textContent).toContain("Approve work command");
    expect(screen.container.textContent).toContain("Approve review page");
    expect(screen.container.textContent).not.toContain("Review finished work you did not write");
  });

  it("says why work was not finished and what lets it go on", async () => {
    state.projections.clear();
    const verificationUrl = "https://accounts.google.com/signin/continue?token=test";
    const failures = {
      limited: {
        class: "usage_limit",
        message: "429 rate_limit_error",
        code: "api_error_429",
        retryable: true,
        resetAt: "2026-01-01T05:00:00.000Z",
      },
      unverified: {
        class: "permission_error",
        message: "Verify your account.",
        code: "VALIDATION_REQUIRED",
        retryable: false,
        verificationUrl,
      },
      refused: {
        class: "validation_error",
        message: "The message is too long.",
        code: null,
        retryable: null,
      },
    } satisfies Record<string, BotTask["failureDetail"]>;
    const checked = makeTask({ id: BotTaskId.make("checked"), ordinal: 4 });
    await using screen = await mountConversation([
      ...Object.entries(failures).map(([id, failureDetail], index) =>
        makeTask({ id: BotTaskId.make(id), ordinal: index + 1, status: "failed", failureDetail }),
      ),
      checked,
      makeTask({
        id: BotTaskId.make("review"),
        ordinal: 5,
        kind: "review",
        reviewForTaskId: checked.id,
        status: "failed",
        failureDetail: failures.unverified,
      }),
      makeTask({
        id: BotTaskId.make("cut-off"),
        ordinal: 6,
        status: "active",
        completedAt: null,
        failureDetail: { ...failures.refused, class: "provider_error", message: "No connection." },
      }),
      makeTask({
        id: BotTaskId.make("aside"),
        ordinal: 8,
        status: "queued",
        completedAt: null,
        outcomeDetail: {
          outcome: "completed_unverified",
          summary: "Half is checked.",
          verification: null,
          remainingRisks: null,
        },
        failureDetail: {
          ...failures.refused,
          class: "unknown",
          code: "waits_until",
          message: "Half is checked.",
          resetAt: "2099-01-01T05:00:00.000Z",
        },
      }),
      makeTask({
        id: BotTaskId.make("full"),
        ordinal: 7,
        status: "queued",
        startedAt: null,
        completedAt: null,
        kind: "review",
        reviewForTaskId: checked.id,
        reviewRound: 1,
        failureDetail: failures.limited,
      }),
    ]);

    // Work under way goes on by itself, so it says what it waits for and not that it failed.
    const textOf = (attribute: string) =>
      screen.container.querySelector(`[data-bot-${attribute}]`)?.textContent;
    expect(textOf('task-id="cut-off"')).toContain("I'll try again by myself");
    expect(textOf('task-id="cut-off"')).toContain("No connection.");
    expect(textOf('task-id="aside"')).toMatch(/I'm waiting until .*\d:\d\d.*, then I'll go on/);
    expect(textOf('task-id="aside"')).toContain("Half is checked.");
    expect(textOf('review-task-id="full"')).toContain("I'll go on as soon as there is room");
    expect(textOf('review-task-id="full"')).not.toContain("rate_limit_error");

    const limited = screen.container.querySelector('[data-bot-task-id="limited"]')?.textContent;
    expect(limited).toMatch(/I can go on after .*\d:\d\d/);
    expect(limited).not.toContain("rate_limit_error");
    const links = screen.getByRole("link", { name: "Verify Google account" }).elements();
    expect(
      links.map((link) => [
        link.closest("[data-bot-task-id]")?.getAttribute("data-bot-task-id"),
        link.getAttribute("href"),
      ]),
    ).toEqual([
      ["unverified", verificationUrl],
      ["review", verificationUrl],
    ]);
    await expect.element(screen.getByText("The message is too long.")).toBeVisible();
  });

  it("says that work is stopping from its Stop on, and not for the Stop of an earlier turn", async () => {
    using _now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-01T00:10:05.000Z"));
    state.projections.clear();
    const began = DateTime.makeUnsafe("2026-01-01T00:05:00.000Z");
    const working = (taskId: string, threadId: ThreadId, stoppedAt: string) => {
      state.projections.set(threadId, {
        projection: {
          thread: { id: threadId },
          runs: [
            {
              id: `run:${taskId}`,
              userMessageId: `bot-task-message:${taskId}`,
              status: "waiting",
              requestedAt: began,
              startedAt: began,
            },
          ],
          turnItems: [
            {
              id: `item:stop:${taskId}`,
              // Words in line behind another turn have their Stop recorded on that one.
              runId: "run:earlier",
              type: "run_interrupt_request",
              status: "completed",
              startedAt: DateTime.makeUnsafe(stoppedAt),
            },
          ],
          nodes: [],
          runtimeRequests: [],
          messages: [],
          subagents: [],
        },
      });
      return makeTask({
        id: BotTaskId.make(taskId),
        status: "active",
        threadId,
        completedAt: null,
      });
    };
    const onStop = vi.fn();
    const going = working("task-going", workThreadId, "2026-01-01T00:04:00.000Z");
    const stopped = working("task-stopped", reviewThreadId, "2026-01-01T00:10:00.000Z");
    await using screen = await mountConversation(
      [going, { ...stopped, ordinal: 2 }],
      [],
      [],
      onStop,
    );

    await expect.element(screen.getByText("Stopping…").first()).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Stopping…" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Stop this work" }));
    expect(onStop).toHaveBeenCalledExactlyOnceWith(going);
  });

  it("splits legacy appended review feedback out of the user bubble", async () => {
    state.projections.clear();
    const legacyTask = makeTask({
      id: BotTaskId.make("task-legacy"),
      ordinal: 1,
      prompt:
        "Reply with ROUTINE041_OK only.\n\nReview round 1 sent this back: No command evidence found.",
      status: "done",
      outcome: "completed_unverified",
      reviewRound: 1,
    });

    await using screen = await mountConversation([legacyTask]);

    const bubble = screen.container.querySelector(".bg-message");
    expect(bubble?.textContent).toBe("Reply with ROUTINE041_OK only.");
    expect(screen.container.textContent).toContain("Review round 1");
    expect(screen.container.textContent).toContain("No command evidence found.");
  });
});

describe("BotConversation helpers", () => {
  it("names who worked on what under each turn, and what a turn without a run waits for", async () => {
    state.projections.clear();
    const settled = makeTask({
      id: BotTaskId.make("task-settled"),
      kind: "chat",
      replyExcerpt: "Both parts are done.",
      threadId: workThreadId,
    });
    const waiting = makeTask({
      id: BotTaskId.make("task-waiting"),
      ordinal: 2,
      kind: "chat",
      status: "active",
      threadId: workThreadId,
      completedAt: null,
    });
    const helper = (id: string, runId: string, title: string, model: string, status: string) => ({
      id,
      runId,
      title,
      status,
      prompt: title,
      origin: "app_owned",
      childThreadId: `thread-${id}`,
      modelSelection: { instanceId: "claudeAgent", model },
      result: status === "failed" ? "The usage limit is reached.\n\nWork is kept." : null,
      startedAt: null,
      completedAt: null,
      updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
    });
    state.projections.set(workThreadId, {
      projection: {
        thread: { id: workThreadId },
        runs: [settled, waiting].map((task) => ({
          id: `run-${task.id}`,
          userMessageId: `bot-task-message:${task.id}`,
          status: "completed",
        })),
        messages: [],
        nodes: [],
        turnItems: [],
        runtimeRequests: [],
        subagents: [
          helper("typos", "run-task-settled", "Find typos", "claude-opus-4-6", "failed"),
          helper("tests", "run-task-waiting", "List the tests", "gpt-5.4", "running"),
          helper("links", "run-task-waiting", "Check the links", "gemini-3-pro", "running"),
        ],
      },
    });

    const other = (id: string, ordinal: number, run: object) => {
      const task = { ...waiting, id: BotTaskId.make(id), ordinal, threadId: ThreadId.make(id) };
      const userMessageId = `bot-task-message:${id}`;
      const runs = [{ id: `run-${id}`, userMessageId, ...run }];
      const empty = { messages: [], nodes: [], turnItems: [], runtimeRequests: [], subagents: [] };
      state.projections.set(id, { projection: { ...empty, thread: { id }, runs } });
      return task;
    };
    const inLine = other("in-line", 3, {
      status: "queued",
      requestedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
    });
    const testing = other("testing", 4, { status: "completed" });
    state.shells.set(testing.threadId, {
      pendingBackgroundTasks: [
        { taskId: "tests", kind: "command", description: "npm test", awaited: true },
      ],
    });

    await using screen = await mountConversation([settled, waiting, inLine, testing]);

    const turn = (task: BotTask) =>
      screen.container.querySelector<HTMLElement>(`[data-bot-task-id="${task.id}"]`);
    expect(turn(settled)?.textContent).toContain("Find typos");
    expect(turn(settled)?.textContent).toContain("Claude Opus 4.6");
    expect(turn(settled)?.textContent).toContain("The usage limit is reached.");
    expect(turn(settled)?.textContent).not.toContain("Work is kept.");
    expect(turn(waiting)?.textContent).toContain("Waiting for 2 helpers");
    expect(turn(waiting)?.textContent).toContain("GPT-5.4");
    expect(turn(waiting)?.textContent).toContain("Gemini 3 Pro");
    expect(turn(waiting)?.textContent).not.toContain("Find typos");
    expect(turn(inLine)?.textContent).toContain("Waiting for my turn");
    expect(turn(testing)?.textContent).toContain("Waiting for something in the background");
    expect(screen.container.textContent).not.toContain("Needs you");
  });

  it("lets the owner answer what a run asks that a helper of an earlier turn woke", async () => {
    state.projections.clear();
    const running = makeTask({
      id: BotTaskId.make("task-running"),
      status: "active",
      threadId: workThreadId,
      completedAt: null,
    });
    state.projections.set(
      workThreadId,
      makeApprovalProjection({
        threadId: workThreadId,
        taskId: "task-earlier",
        runId: "run-woken",
        requestId: "req-woken",
        toolType: "command_execution",
        detail: "git push",
      }),
    );

    await using screen = await mountConversation([running]);

    await expect.element(screen.getByTestId("approval-action-req-woken")).toBeVisible();
  });
});

describe("BotConversation with other bots", () => {
  it("shows what one turn read together, what was added to work, and who stopped it", async () => {
    const mate = (name: string) => ({ ...bot, id: BotId.make(name), name });
    const roster = ["Captain", "Ann", "Ben"].map(mate);
    const of = (name: string, id: string, prompt: string, overrides: Partial<BotTask> = {}) =>
      makeTask({ id: BotTaskId.make(id), botId: BotId.make(name), prompt, ...overrides });
    const page1 = of("Ann", "page", "Build the page", { outcome: "verified" });
    const form = of("Ben", "form", "Build the form", { outcome: "verified" });
    const words = of("Ben", "words", "Write the words", { status: "active", completedAt: null });
    const asked = of("Captain", "asked", "Look after the shop");
    const head = makeTask({
      id: BotTaskId.make("head"),
      reportForTaskId: page1.id,
      replyExcerpt: "Both parts are back.",
    });
    const work = makeTask({
      id: BotTaskId.make("work"),
      ordinal: 4,
      prompt: "Paint the door",
      threadId: ThreadId.make("thread-work"),
      status: "cancelled",
      delegatedByTaskId: asked.id,
      stop: { byTaskId: asked.id, reason: "Nobody needs it." },
      startedAt: "2026-01-01T00:02:00.000Z",
    });
    const joined = [
      makeTask({
        id: BotTaskId.make("joined-form"),
        ordinal: 2,
        reportForTaskId: form.id,
        joinedTaskId: head.id,
      }),
      makeTask({
        id: BotTaskId.make("joined-words"),
        ordinal: 3,
        prompt: "The shop can open now.",
        reportForTaskId: words.id,
        interim: true,
        joinedTaskId: head.id,
      }),
      makeTask({
        id: BotTaskId.make("joined-blue"),
        ordinal: 5,
        prompt: "Make it blue",
        delegatedByTaskId: asked.id,
        continuesTaskId: work.id,
        joinedTaskId: work.id,
      }),
    ];
    await using screen = await mountConversation([head, work], [], roster, undefined, {
      joined,
      allTasks: [page1, form, words, asked, head, work],
    });
    const turn = screen.container.querySelector('[data-bot-task-id="head"]')!;
    for (const text of ["Build the page", "Build the form", "The shop can open now."]) {
      expect(turn.textContent).toContain(text);
    }
    expect(turn.textContent).toContain("is still at it");
    expect(turn.querySelectorAll("[data-bot-reply]")).toHaveLength(1);
    const stopped = screen.container.querySelector('[data-bot-task-id="work"]')!;
    for (const text of ["Added by Captain", "Make it blue", "Stopped by Captain"]) {
      expect(stopped.textContent).toContain(text);
    }
    expect(stopped.textContent).toContain("Nobody needs it.");
  });
});

describe("BotConversation routines", () => {
  it("shows a routine where a bot set it up, and its runs apart from what the owner said", async () => {
    state.projections.clear();
    const docs: Bot = { ...bot, id: BotId.make("bot-docs"), name: "Docs" };
    const asked = makeTask({ id: BotTaskId.make("asked"), kind: "chat", replyExcerpt: "Done." });
    const routine: BotRoutine = {
      id: BotRoutineId.make("trending"),
      botId,
      name: "Trending",
      instruction: "Look at what is trending.",
      enabled: true,
      schedule: { type: "interval", everyMs: 3_600_000 },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
      changedInTaskId: asked.id,
      writtenByBot: true,
    };
    const run = makeTask({
      id: BotTaskId.make("run"),
      ordinal: 2,
      prompt: routine.instruction,
      status: "failed",
      routineId: routine.id,
    });
    const turn = (screen: Awaited<ReturnType<typeof mountConversation>>, task: BotTask) =>
      screen.container.querySelector<HTMLElement>(`[data-bot-task-id="${task.id}"]`)!;
    {
      await using screen = await mountConversation(
        [asked, run],
        [routine, { ...routine, id: BotRoutineId.make("weekly"), botId: docs.id, name: "Weekly" }],
        [bot, docs],
      );
      const cards = [...turn(screen, asked).querySelectorAll("li")];
      expect(cards.map((card) => card.textContent)).toEqual([
        expect.stringMatching(/^TrendingEvery hour/),
        expect.stringMatching(/^WeeklyDocs · Every hour/),
      ]);
      expect(cards.map((card) => card.querySelector('[role="switch"]')?.ariaChecked)).toEqual([
        "true",
        "true",
      ]);
      expect(turn(screen, run).textContent).toContain(routine.instruction);
      expect(turn(screen, run).querySelector(".bg-message")).toBeNull();
      const named = screen.getByRole("button", { name: "Open the routine Trending" });
      await expect.element(named).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
    }
    // Without its routine a run could only be repeated as if the owner had said it.
    await using screen = await mountConversation([asked, run]);
    expect(turn(screen, run).textContent).toContain("Routine");
    expect(screen.getByRole("button", { name: "Try again" }).query()).toBeNull();
    expect(turn(screen, asked).querySelector("li")).toBeNull();
  });
});

describe("BotConversation scrolling", () => {
  it("follows what arrives until its reader scrolls up", async () => {
    state.projections.clear();
    await using screen = await mountConversation(
      Array.from({ length: 12 }, (_, index) =>
        makeTask({ id: BotTaskId.make(`task-${index}`), ordinal: index + 1 }),
      ),
    );
    const list = screen.container.querySelector<HTMLElement>(".overflow-y-auto")!;
    const hiddenBelow = () => list.scrollHeight - list.clientHeight - list.scrollTop;
    await expect.poll(hiddenBelow).toBeLessThan(1);

    // The browser reports a jump to the end a frame later, when more may have arrived.
    const arrival = document.createElement("div");
    arrival.style.height = "600px";
    list.firstElementChild!.append(arrival);
    list.dispatchEvent(new Event("scroll"));
    await expect.poll(hiddenBelow).toBeLessThan(1);

    await userEvent.wheel(list, { delta: { y: -300 } });
    await expect.element(page.getByRole("button", { name: "Scroll to end" })).toBeVisible();
  });
});
