import {
  BotId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  type Bot,
  type BotTask,
} from "@stego-dev/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type AnyRouter,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render, type Screen } from "../../../test/render";
import { botPanelRef, selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { SidebarProvider } from "../ui/sidebar";
import { BotTaskList } from "./BotTaskList";

vi.mock("~/state/entities", () => ({
  useQuietThreadShells: () => [],
}));

vi.mock("~/state/environments", () => ({
  useConnectedEnvironmentIds: () => [],
  usePrimaryEnvironmentId: () => null,
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success", value: undefined }),
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: () => true,
}));

vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  const { Atom } = await import("effect/reactivity");
  const canAssignTask = Atom.make(true);
  return {
    ...original,
    serverEnvironment: {
      ...original.serverEnvironment,
      enqueueBotTask: {
        permissionAtom: () => canAssignTask,
      },
    },
  };
});

vi.mock("~/hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@stego-dev/contracts/settings");
  return {
    useClientSettings: <T,>(selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => T) =>
      selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS,
  };
});

const environmentId = EnvironmentId.make("env-test");

function makeBot(id: string, name: string, archivedAt: string | null = null): Bot {
  return {
    id: BotId.make(id),
    name,
    purpose: "Test assistant",
    avatarSeed: id,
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
    archivedAt,
  };
}

function makeTask({
  id,
  botId,
  ordinal,
  prompt,
  status,
  kind = "task",
  createdAt,
}: {
  readonly id: string;
  readonly botId: BotId;
  readonly ordinal: number;
  readonly prompt: string;
  readonly status: BotTask["status"];
  readonly kind?: BotTask["kind"];
  readonly createdAt: string;
}): BotTask {
  return {
    id: BotTaskId.make(id),
    botId,
    ordinal,
    prompt,
    status,
    threadId: null,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind,
    reviewRound: 0,
    replyExcerpt: null,
    failureDetail: null,
    createdAt,
    startedAt: null,
    completedAt: null,
  };
}

async function mountBotTaskList({
  bots,
  tasks,
  width = 800,
}: {
  readonly bots: readonly Bot[];
  readonly tasks: readonly BotTask[];
  readonly width?: number;
}): Promise<{ readonly screen: Screen; readonly router: AnyRouter }> {
  await page.viewport(width, 800);
  const rootRoute = createRootRoute();
  const botsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "bots",
    component: () => (
      <SidebarProvider>
        <div className="flex min-w-0 flex-1 flex-col">
          <BotTaskList bots={bots} tasks={tasks} environmentId={environmentId} />
        </div>
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([botsRoute]),
    history: createMemoryHistory({ initialEntries: ["/bots"] }),
  });
  await router.load();
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  const screen = await render(<RouterProvider router={router} />, {
    container,
    router: false,
  });
  return { screen, router };
}

describe("BotTaskList", () => {
  it("renders done and cancelled work as distinct terminal states", async () => {
    const bot = makeBot("bot-alpha", "Alpha");
    const done = makeTask({
      id: "task-done",
      botId: bot.id,
      ordinal: 1,
      prompt: "Finished migration",
      status: "done",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const cancelled = makeTask({
      id: "task-cancelled",
      botId: bot.id,
      ordinal: 2,
      prompt: "Cancelled migration",
      status: "cancelled",
      createdAt: "2026-01-03T00:00:00.000Z",
    });
    const mounted = await mountBotTaskList({ bots: [bot], tasks: [done, cancelled] });
    await using screen = mounted.screen;

    const doneRow = screen.getByRole("button", { name: /Finished migration/ });
    const cancelledRow = screen.getByRole("button", { name: /Cancelled migration/ });
    await expect.element(doneRow).toBeVisible();
    await expect.element(cancelledRow).toBeVisible();
    expect(doneRow.element().textContent).toContain("Done");
    expect(doneRow.element().textContent).not.toContain("Cancelled");
    expect(cancelledRow.element().textContent).toContain("Cancelled");
  });

  it("excludes chat turns and tasks owned by archived bots", async () => {
    const active = makeBot("bot-active", "Active bot");
    const archived = makeBot("bot-archived", "Archived bot", "2026-01-04T00:00:00.000Z");
    const work = makeTask({
      id: "task-work",
      botId: active.id,
      ordinal: 1,
      prompt: "Tracked work",
      status: "queued",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const chat = makeTask({
      id: "task-chat",
      botId: active.id,
      ordinal: 2,
      prompt: "Chat-only exchange",
      status: "done",
      kind: "chat",
      createdAt: "2026-01-03T00:00:00.000Z",
    });
    const archivedWork = makeTask({
      id: "task-archived",
      botId: archived.id,
      ordinal: 1,
      prompt: "Archived bot work",
      status: "queued",
      createdAt: "2026-01-04T00:00:00.000Z",
    });
    const mounted = await mountBotTaskList({
      bots: [active, archived],
      tasks: [work, chat, archivedWork],
    });
    await using screen = mounted.screen;

    const list = screen.getByRole("list", { name: "Tasks" });
    await expect.element(list.getByRole("button")).toHaveLength(1);
    expect(list.element().textContent).toContain("Tracked work");
    expect(list.element().textContent).not.toContain("Chat-only exchange");
    expect(list.element().textContent).not.toContain("Archived bot work");
  });

  it("ranks work needing approval before newer queued work", async () => {
    const bot = makeBot("bot-alpha", "Alpha");
    const approval = makeTask({
      id: "task-approval",
      botId: bot.id,
      ordinal: 1,
      prompt: "Rollout plan",
      status: "awaiting_approval",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const queued = makeTask({
      id: "task-queued",
      botId: bot.id,
      ordinal: 2,
      prompt: "Newer queued work",
      status: "queued",
      createdAt: "2026-01-05T00:00:00.000Z",
    });
    const mounted = await mountBotTaskList({ bots: [bot], tasks: [queued, approval] });
    await using screen = mounted.screen;

    const rows = screen.getByRole("list", { name: "Tasks" }).getByRole("button");
    await expect.element(rows).toHaveLength(2);
    expect(rows.nth(0).element().textContent).toContain("Rollout plan");
    expect(rows.nth(0).element().textContent).toMatch(/approval/i);
    expect(rows.nth(1).element().textContent).toContain("Newer queued work");
    expect(rows.nth(1).element().textContent).toContain("Queued");
  });

  it("searches prompts and navigates to the selected task", async () => {
    const bot = makeBot("bot-alpha", "Alpha");
    const parserTask = makeTask({
      id: "task-parser",
      botId: bot.id,
      ordinal: 1,
      prompt: "Investigate parser regression",
      status: "queued",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const notesTask = makeTask({
      id: "task-notes",
      botId: bot.id,
      ordinal: 2,
      prompt: "Write release notes",
      status: "queued",
      createdAt: "2026-01-03T00:00:00.000Z",
    });
    const mounted = await mountBotTaskList({ bots: [bot], tasks: [parserTask, notesTask] });
    await using screen = mounted.screen;

    await userEvent.fill(
      screen.getByRole("searchbox", { name: "Search tasks" }),
      "parser regression",
    );
    const rows = screen.getByRole("list", { name: "Tasks" }).getByRole("button");
    await expect.element(rows).toHaveLength(1);
    await expect.element(rows.first()).toBeVisible();
    expect(rows.first().element().textContent).toContain("Investigate parser regression");

    await rows.first().click();
    await vi.waitFor(() => {
      expect(mounted.router.state.location.pathname).toBe("/bots");
      expect(mounted.router.state.location.search).toEqual({
        environment: environmentId,
        bot: bot.id,
        task: parserTask.id,
        panel: "work",
      });
    });
  });

  it("opens work in place of the files left open beside the bot's conversation", async () => {
    const bot = makeBot("bot-alpha", "Alpha");
    const task = makeTask({
      id: "task-parser",
      botId: bot.id,
      ordinal: 1,
      prompt: "Investigate parser regression",
      status: "queued",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const panelRef = botPanelRef(environmentId, bot.id);
    useRightPanelStore.getState().openFile(panelRef, "docs/report.pdf");
    const mounted = await mountBotTaskList({ bots: [bot], tasks: [task] });
    await using screen = mounted.screen;

    await screen.getByRole("button", { name: /Investigate parser regression/ }).click();
    await vi.waitFor(() =>
      expect(mounted.router.state.location.search).toMatchObject({ task: task.id, panel: "work" }),
    );
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef),
    ).toMatchObject({ isOpen: false, surfaces: [{ relativePath: "docs/report.pdf" }] });
  });

  it("does not overflow horizontally at 235px with long Korean names", async () => {
    const bot = makeBot(
      "bot-korean",
      "매우긴한국어봇이름이지만줄바꿈없이이어져도사이드바밖으로벗어나지않아야합니다",
    );
    const task = makeTask({
      id: "task-korean",
      botId: bot.id,
      ordinal: 1,
      prompt: "한국어작업이름도매우길고공백없이이어져있을때목록행이가로로넘치지않아야합니다",
      status: "queued",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    const mounted = await mountBotTaskList({ bots: [bot], tasks: [task], width: 235 });
    await using screen = mounted.screen;

    const list = screen.getByRole("list", { name: "Tasks" });
    const rows = list.getByRole("button");
    await expect.element(rows).toHaveLength(1);
    expect(screen.container.clientWidth).toBe(235);
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth);
    const containerRight = screen.container.getBoundingClientRect().right;
    const rowElements = Array.from(list.element().querySelectorAll("button"));
    expect(rowElements).toHaveLength(1);
    for (const row of rowElements) {
      const rect = row.getBoundingClientRect();
      expect(rect.width).toBeLessThanOrEqual(235);
      expect(rect.right).toBeLessThanOrEqual(containerRight + 1);
    }
  });
});
