import {
  BotId,
  BotRoutineId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type Bot,
  type BotRoutine,
  type BotRoutineSchedule,
  type BotTask,
} from "@stego-dev/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import { useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render, type Screen } from "../../../test/render";
import { BotWorkPanel } from "./BotWorkPanel";

const state = vi.hoisted(() => ({
  botsLiveRequest: { query: "botsLive" },
  routines: [] as ReadonlyArray<unknown>,
  structure: null as unknown,
  rows: [] as ReadonlyArray<unknown>,
}));

vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  return {
    ...original,
    serverEnvironment: {
      ...original.serverEnvironment,
      botsLive: () => state.botsLiveRequest,
    },
  };
});

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (request: unknown) => ({
    data: request === state.botsLiveRequest ? { routines: state.routines } : null,
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
}));

vi.mock("~/state/entities", () => ({
  useQuietThreadProjection: () => state.structure,
  useQuietThreadShell: () => null,
  useTimelineVisibleTurnItems: () => state.rows,
}));

vi.mock("~/state/queries", () => ({
  useTurnItemDetail: () => ({ data: undefined, isPending: false }),
}));

vi.mock("~/hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@stego-dev/contracts/settings");
  return {
    useClientSettings: <T,>(selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => T) =>
      selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS,
  };
});

const environmentId = EnvironmentId.make("env-test");
const botId = BotId.make("bot-alpha");
const noop = () => {};

type Panel = ComponentProps<typeof BotWorkPanel>["panel"];

const bot: Bot = {
  id: botId,
  name: "Alpha",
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

function makeTask(prompt: string): BotTask {
  return {
    id: BotTaskId.make("task-long"),
    botId,
    ordinal: 1,
    prompt,
    status: "active",
    threadId: null,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind: "task",
    reviewRound: 0,
    replyExcerpt: null,
    failureDetail: null,
    createdAt: "2026-01-02T00:00:00.000Z",
    startedAt: "2026-01-02T00:00:00.000Z",
    completedAt: null,
  };
}

function makeRoutine({
  id,
  name,
  schedule,
  owner = botId,
}: {
  readonly id: string;
  readonly name: string;
  readonly schedule: BotRoutineSchedule;
  readonly owner?: BotId;
}): BotRoutine {
  return {
    id: BotRoutineId.make(id),
    botId: owner,
    name,
    instruction: `${name} instruction`,
    enabled: true,
    schedule,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    nextRunAt: "2026-01-03T00:00:00.000Z",
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

function BotWorkPanelFixture({
  task,
  onOpenRoutine,
}: {
  readonly task: BotTask;
  readonly onOpenRoutine: (id: BotRoutineId) => void;
}) {
  const [panel, setPanel] = useState<Panel>("work");
  return (
    <div className="flex h-[560px] min-w-0 flex-col overflow-hidden">
      <BotWorkPanel
        bot={bot}
        task={task}
        environmentId={environmentId}
        panel={panel}
        onPanelChange={setPanel}
        onClose={noop}
        onFeedback={noop}
        onOpenRoutine={onOpenRoutine}
      />
    </div>
  );
}

async function mountBotWorkPanel({
  task,
  onOpenRoutine,
  width = 260,
}: {
  readonly task: BotTask;
  readonly onOpenRoutine: (id: BotRoutineId) => void;
  readonly width?: number;
}): Promise<Screen> {
  await page.viewport(width, 800);
  const rootRoute = createRootRoute();
  const botsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "bots",
    component: () => <BotWorkPanelFixture task={task} onOpenRoutine={onOpenRoutine} />,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([botsRoute]),
    history: createMemoryHistory({ initialEntries: ["/bots"] }),
  });
  await router.load();
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  return render(<RouterProvider router={router} />, {
    container,
    router: false,
  });
}

describe("BotWorkPanel", () => {
  it("keeps routines and long task text inside a 260px work panel", async () => {
    const longTaskPrompt =
      "RefactorTheBotWorkPanelWithoutAnyHorizontalOverflowABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789매우긴한국어작업설명도공백없이이어져있어도좁은패널안에서줄바꿈되어야합니다";
    const longKoreanRoutineName =
      "매일아침우선순위를정리하고중요한알림을놓치지않도록확인하는매우긴한국어상호작용이름";
    const morningRoutine = makeRoutine({
      id: "routine-morning",
      name: "Morning review",
      schedule: { type: "fixed_time", timeOfDay: "07:30", weekdays: [1, 2, 3, 4, 5] },
    });
    const koreanRoutine = makeRoutine({
      id: "routine-korean",
      name: longKoreanRoutineName,
      schedule: { type: "interval", everyMs: 90 * 60_000 },
    });
    const unrelatedRoutine = makeRoutine({
      id: "routine-unrelated",
      name: "Unrelated bot routine",
      owner: BotId.make("bot-unrelated"),
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
    });
    state.routines = [morningRoutine, koreanRoutine, unrelatedRoutine];
    const onOpenRoutine = vi.fn();
    await using screen = await mountBotWorkPanel({
      task: makeTask(longTaskPrompt),
      onOpenRoutine,
    });

    const morningRow = screen.getByRole("button", { name: /Morning review/ });
    const koreanRow = screen.getByRole("button", { name: /매일아침우선순위/ });
    await expect.element(screen.getByRole("heading", { name: "Routines" })).toBeVisible();
    await expect.element(morningRow).toBeVisible();
    await expect.element(koreanRow).toBeVisible();
    expect(morningRow.element().textContent).toMatch(/Weekdays at /);
    expect(koreanRow.element().textContent).toContain("Every 90 min");
    await expect.element(screen.getByText("Unrelated bot routine")).not.toBeInTheDocument();

    const prompt = screen.getByText(longTaskPrompt);
    await expect.element(prompt).toBeVisible();
    expect(screen.container.clientWidth).toBe(260);
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth);
    expect(prompt.element().scrollWidth).toBeLessThanOrEqual(prompt.element().clientWidth + 1);

    await page.screenshot({ path: ".vitest-bot-work-panel/work-panel-260.png" });

    await userEvent.click(koreanRow);
    expect(onOpenRoutine).toHaveBeenCalledTimes(1);
    expect(onOpenRoutine).toHaveBeenCalledWith(koreanRoutine.id);

    await userEvent.click(screen.getByRole("tab", { name: "Changes" }));
    await expect
      .element(screen.getByRole("tab", { name: "Changes" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("No file changes recorded for this work.")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Routines" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
    await expect
      .element(screen.getByRole("tab", { name: "Activity" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByText("Getting started")).toBeVisible();

    await userEvent.click(screen.getByRole("tab", { name: "Work" }));
    await expect
      .element(screen.getByRole("tab", { name: "Work" }))
      .toHaveAttribute("aria-selected", "true");
    await expect.element(screen.getByRole("heading", { name: "Routines" })).toBeVisible();
  });

  it("shows the Claude pause instead of thinking when the bot reaches its limit", async () => {
    const at = DateTime.makeUnsafe("2026-01-02T00:00:00.000Z");
    const threadId = ThreadId.make("limited-thread");
    const message =
      "Claude usage limit reached. This turn is paused until the 5-hour limit resets in 2h.";
    const notice = {
      id: "limit",
      runId: "run-limited",
      providerTurnId: "turn",
      parentItemId: null,
      nativeItemRef: { driver: "claudeAgent", nativeId: "usage-limit:turn:five_hour:123" },
      type: "system_notice",
      status: "completed",
      message,
      title: message,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
    };
    state.rows = [{ item: notice }];
    state.structure = {
      projection: {
        thread: { id: threadId },
        runs: [
          {
            id: notice.runId,
            ordinal: 1,
            userMessageId: "bot-task-message:task-long",
            status: "running",
            providerInstanceId: "claudeAgent",
            requestedAt: at,
            startedAt: at,
            completedAt: null,
          },
        ],
        messages: [],
        providerTurns: [],
        providerSessions: [],
        turnItems: [notice],
        subagents: [],
      },
    };
    await using screen = await mountBotWorkPanel({
      task: { ...makeTask("Hello"), threadId },
      onOpenRoutine: noop,
    });
    await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
    await expect.element(screen.getByText(message).first()).toBeVisible();
    await expect.element(screen.getByText("Thinking")).not.toBeInTheDocument();
  });

  it("says that the engine is starting, not that it thinks, once Stego has readied the workspace", async () => {
    const at = DateTime.makeUnsafe("2026-01-02T00:00:00.000Z");
    const threadId = ThreadId.make("thread-first");
    const workspace = {
      id: "item-workspace",
      runId: "run-first",
      providerTurnId: null,
      type: "command_execution",
      status: "completed",
      title: "Workspace ready",
      input: "Preparing workspace",
      startedAt: at,
      completedAt: at,
      updatedAt: at,
    };
    state.rows = [{ item: workspace }];
    state.structure = {
      projection: {
        thread: { id: threadId },
        runs: [
          {
            id: "run-first",
            ordinal: 1,
            userMessageId: "bot-task-message:task-long",
            status: "starting",
            providerInstanceId: "claudeAgent",
            activeAttemptId: "attempt-first",
            requestedAt: at,
            startedAt: null,
            completedAt: null,
          },
        ],
        messages: [],
        providerTurns: [],
        providerSessions: [
          { providerInstanceId: "claudeAgent", driver: "claudeAgent", status: "starting" },
        ],
        turnItems: [workspace],
        subagents: [],
      },
    };
    await using screen = await mountBotWorkPanel({
      task: { ...makeTask("Hello"), threadId },
      onOpenRoutine: noop,
    });

    await expect.element(screen.getByRole("button", { name: "Getting started" })).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: "Activity" }));
    await expect.element(screen.getByText("Starting Claude")).toBeVisible();
    await expect.element(screen.getByText("Thinking")).not.toBeInTheDocument();
  });
});
