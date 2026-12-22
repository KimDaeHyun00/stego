import {
  BotId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  type Bot,
  type BotTask,
} from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import Sidebar from "../Sidebar";
import { BotSidebar } from "../bots/BotSidebar";
import { useBotsEnvironmentId } from "~/state/bots";
import { useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery, type EnvironmentQueryView } from "~/state/query";
import { SidebarProvider } from "../ui/sidebar";
import { GlobalNavigationRail } from "./GlobalNavigationRail";
import { SIDEBAR_BOTS_EXPANDED_KEY, SidebarBotsSection } from "./SidebarBotsSection";

vi.mock("~/state/bots", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/bots")>();
  return {
    ...actual,
    useBotsEnvironmentId: vi.fn(),
  };
});
vi.mock("~/state/entities", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/entities")>();
  return {
    ...actual,
    useQuietThreadShells: vi.fn(() => []),
  };
});
vi.mock("~/state/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/state/query")>();
  return {
    ...actual,
    useEnvironmentQuery: vi.fn(),
  };
});

const ENV_ID = EnvironmentId.make("env-test");
const PROJECT_ID = ProjectId.make("project-test");

function makeBot(
  overrides: Omit<Partial<Bot>, "id"> & { readonly id: string; readonly name: string },
): Bot {
  const { id, name, ...rest } = overrides;
  return {
    id: BotId.make(id),
    name,
    purpose: "General helper",
    avatarSeed: id,
    avatarHue: 210,
    projectId: PROJECT_ID,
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
    ...rest,
  };
}

function makeTask(
  overrides: Omit<Partial<BotTask>, "id"> & {
    readonly id: string;
    readonly botId: BotId;
    readonly ordinal: number;
    readonly status: BotTask["status"];
  },
): BotTask {
  const { id, botId, ordinal, status, ...rest } = overrides;
  return {
    id: BotTaskId.make(id),
    botId,
    ordinal,
    prompt: "Run checks",
    status,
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
    ...rest,
  };
}

function makeQueryResult(
  data: {
    readonly bots: readonly Bot[];
    readonly tasks: readonly BotTask[];
    readonly routines?: readonly never[];
  } | null,
  options?: { readonly isPending?: boolean; readonly error?: string | null },
): EnvironmentQueryView<unknown, unknown> {
  return {
    data: data === null ? null : { routines: [], suggestions: [], ...data },
    dataUpdatedAt: data === null ? 0 : 1,
    error: options?.error ?? null,
    failure: options?.error ? new Error(options.error) : null,
    isPending: options?.isPending ?? false,
    isSuccess: data !== null,
    refresh: vi.fn(),
  };
}

function mockBotsState(input: {
  readonly environmentId: EnvironmentId | null;
  readonly query: EnvironmentQueryView<unknown, unknown>;
}) {
  vi.mocked(useBotsEnvironmentId).mockReturnValue(input.environmentId);
  vi.mocked(useQuietThreadShells).mockReturnValue([]);
  vi.mocked(useEnvironmentQuery).mockReturnValue(input.query);
}

describe("SidebarBotsSection", () => {
  it("renders nothing when no environment is connected or bots query has no snapshot", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    mockBotsState({ environmentId: null, query: makeQueryResult(null) });
    await using noEnvScreen = await render(
      <SidebarProvider>
        <SidebarBotsSection />
      </SidebarProvider>,
    );
    expect(noEnvScreen.container.querySelector("[data-sidebar-bots-section]")).toBeNull();

    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult(null, { isPending: true }),
    });
    await using pendingScreen = await render(
      <SidebarProvider>
        <SidebarBotsSection />
      </SidebarProvider>,
    );
    expect(pendingScreen.container.querySelector("[data-sidebar-bots-section]")).toBeNull();

    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult(null, { error: "Disconnected" }),
    });
    await using errorScreen = await render(
      <SidebarProvider>
        <SidebarBotsSection />
      </SidebarProvider>,
    );
    expect(errorScreen.container.querySelector("[data-sidebar-bots-section]")).toBeNull();
  });

  it("shows a compact one-line create button when there are zero bots and opens CreateBotDialog", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({ bots: [], tasks: [] }),
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="w-64">
          <SidebarBotsSection />
        </div>
      </SidebarProvider>,
    );

    const createButton = screen.getByTestId("sidebar-bots-empty-create");
    await expect.element(createButton).toBeVisible();
    await expect.element(createButton).toHaveTextContent("Create your first bot");
    expect(screen.container.querySelector('[data-testid="sidebar-bots-filter-all"]')).toBeNull();

    await userEvent.click(createButton);
    await expect
      .element(page.getByRole("heading", { name: "Name your team's master" }))
      .toBeVisible();
  });

  it("renders status indicators, filters by Attention, navigates on click, and persists collapse state", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    const masterBot = makeBot({
      id: "bot-master",
      name: "Conductor",
      role: "master",
      updatedAt: "2026-01-03T10:00:00.000Z",
    });
    const approvalBot = makeBot({
      id: "bot-approval",
      name: "Deployer",
      updatedAt: "2026-01-03T09:00:00.000Z",
    });
    const answerBot = makeBot({
      id: "bot-answer",
      name: "Reviewer",
      updatedAt: "2026-01-03T08:00:00.000Z",
    });
    const workingBot = makeBot({
      id: "bot-working",
      name: "Builder",
      updatedAt: "2026-01-03T07:00:00.000Z",
    });

    const tasks: BotTask[] = [
      makeTask({
        id: "task-master-done",
        botId: masterBot.id,
        ordinal: 1,
        status: "done",
        replyExcerpt: "Merged the latest release notes.",
        completedAt: "2026-01-03T10:05:00.000Z",
      }),
      makeTask({
        id: "task-approval",
        botId: approvalBot.id,
        ordinal: 1,
        status: "awaiting_approval",
      }),
      makeTask({
        id: "task-answer",
        botId: answerBot.id,
        ordinal: 1,
        status: "done",
        outcome: "needs_input",
      }),
      makeTask({
        id: "task-working",
        botId: workingBot.id,
        ordinal: 1,
        status: "active",
      }),
    ];

    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({
        bots: [masterBot, approvalBot, answerBot, workingBot],
        tasks,
      }),
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="w-64">
          <SidebarBotsSection />
        </div>
      </SidebarProvider>,
    );

    await expect.element(screen.getByTestId("sidebar-bots-urgent-badge")).toHaveTextContent("2");
    await expect.element(screen.getByTestId("sidebar-bots-working-badge")).toHaveTextContent("1");

    const approvalRow = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-bot-row="bot-approval"]',
    )!;
    const answerRow = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-bot-row="bot-answer"]',
    )!;
    const workingRow = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-bot-row="bot-working"]',
    )!;
    const masterRow = screen.container.querySelector<HTMLElement>(
      '[data-sidebar-bot-row="bot-master"]',
    )!;

    expect(approvalRow.querySelector('[data-bot-status-dot="approval"]')).not.toBeNull();
    expect(approvalRow.textContent).toContain("Needs approval");
    expect(answerRow.querySelector('[data-bot-status-dot="answer"]')).not.toBeNull();
    expect(answerRow.textContent).toContain("Answer needed");
    expect(workingRow.querySelector('[data-bot-status-dot="working"]')).not.toBeNull();
    expect(workingRow.textContent).toContain("Working");
    expect(masterRow.querySelector("[data-bot-status-dot]")).toBeNull();
    expect(masterRow.textContent).toContain("Master");
    expect(masterRow.textContent).toContain("Merged the latest release notes.");

    await userEvent.click(screen.getByTestId("sidebar-bots-filter-attention"));
    await expect
      .element(screen.getByTestId("sidebar-bots-filter-attention"))
      .toHaveAttribute("aria-pressed", "true");
    expect(screen.container.querySelector('[data-sidebar-bot-row="bot-master"]')).toBeNull();
    expect(screen.container.querySelector('[data-sidebar-bot-row="bot-approval"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-sidebar-bot-row="bot-working"]')).not.toBeNull();

    await userEvent.click(screen.getByTestId("sidebar-bots-filter-all"));
    expect(screen.container.querySelector('[data-sidebar-bot-row="bot-master"]')).not.toBeNull();

    const navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    await userEvent.click(page.elementLocator(approvalRow));
    expect(navigateSpy).toHaveBeenCalledWith({
      to: "/bots",
      search: {
        environment: ENV_ID,
        bot: approvalBot.id,
      },
    });

    await userEvent.click(screen.getByTestId("sidebar-bots-create"));
    await expect.element(page.getByRole("heading", { name: "Create a bot" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));

    const toggle = screen.getByTestId("sidebar-bots-toggle");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    expect(localStorage.getItem(SIDEBAR_BOTS_EXPANDED_KEY)).toBe("false");
    expect(screen.container.querySelector('[data-sidebar-bot-row="bot-approval"]')).toBeNull();

    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    expect(localStorage.getItem(SIDEBAR_BOTS_EXPANDED_KEY)).toBe("true");
  });

  it("caps preview rows at 5 sorted by approval, working, master, recency and shows View all link", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    const bots: Bot[] = [
      makeBot({ id: "bot-idle-old-1", name: "Old 1", updatedAt: "2026-01-01T01:00:00.000Z" }),
      makeBot({ id: "bot-idle-old-2", name: "Old 2", updatedAt: "2026-01-01T02:00:00.000Z" }),
      makeBot({ id: "bot-idle-new-1", name: "New 1", updatedAt: "2026-01-05T01:00:00.000Z" }),
      makeBot({ id: "bot-idle-new-2", name: "New 2", updatedAt: "2026-01-06T01:00:00.000Z" }),
      makeBot({
        id: "bot-master",
        name: "Master Bot",
        role: "master",
        updatedAt: "2026-01-01T00:30:00.000Z",
      }),
      makeBot({ id: "bot-working", name: "Working Bot", updatedAt: "2026-01-01T00:10:00.000Z" }),
      makeBot({ id: "bot-approval", name: "Approval Bot", updatedAt: "2026-01-01T00:05:00.000Z" }),
    ];
    const tasks: BotTask[] = [
      makeTask({
        id: "t-work",
        botId: BotId.make("bot-working"),
        ordinal: 1,
        status: "active",
      }),
      makeTask({
        id: "t-approval",
        botId: BotId.make("bot-approval"),
        ordinal: 1,
        status: "awaiting_approval",
      }),
    ];

    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({ bots, tasks }),
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="w-64">
          <SidebarBotsSection />
        </div>
      </SidebarProvider>,
    );

    const renderedIds = Array.from(
      screen.container.querySelectorAll<HTMLElement>("[data-sidebar-bot-row]"),
    ).map((element) => element.dataset.sidebarBotRow);
    expect(renderedIds).toEqual([
      "bot-approval",
      "bot-working",
      "bot-master",
      "bot-idle-new-2",
      "bot-idle-new-1",
    ]);

    const viewAllButton = screen.getByTestId("sidebar-bots-view-all");
    await expect.element(viewAllButton).toHaveTextContent("View all 7 bots");

    const navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    await userEvent.click(viewAllButton);
    expect(navigateSpy).toHaveBeenCalledWith({
      to: "/bots",
      search: {
        environment: ENV_ID,
      },
    });
  });

  it("shows empty attention copy when all bots are idle and Attention filter is selected", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({
        bots: [makeBot({ id: "bot-idle", name: "Quiet Bot" })],
        tasks: [],
      }),
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="w-64">
          <SidebarBotsSection />
        </div>
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByTestId("sidebar-bots-filter-attention"));
    await expect.element(screen.getByText("No bots need attention right now.")).toBeVisible();
  });

  it("renders consistent status dots and master badges in BotSidebar and GlobalNavigationRail", async () => {
    const masterBot = makeBot({
      id: "bot-master",
      name: "Conductor",
      role: "master",
    });
    const workingBot = makeBot({
      id: "bot-worker",
      name: "Worker",
    });
    const tasks: BotTask[] = [
      makeTask({
        id: "t-work",
        botId: workingBot.id,
        ordinal: 1,
        status: "active",
      }),
    ];

    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({
        bots: [masterBot, workingBot],
        tasks,
      }),
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-150">
          <GlobalNavigationRail botSection="bots" tasksAvailable onBotSectionChange={() => {}} />
          <div className="flex w-64 flex-col">
            <BotSidebar section="bots" onSectionChange={() => {}} />
          </div>
        </div>
      </SidebarProvider>,
      { router: "/bots" },
    );

    expect(screen.container.querySelector('[data-bot-rail-status="working"]')).not.toBeNull();
    const workerRow = screen.getByRole("button", { name: "Worker (working)" });
    await expect.element(workerRow).toBeVisible();
    await expect.element(workerRow.getByText("Working")).toBeVisible();
    expect(workerRow.element().querySelector('[data-bot-status-dot="working"]')).not.toBeNull();

    const masterRow = screen.getByRole("button", { name: "Conductor, master" });
    await expect.element(masterRow).toBeVisible();
    await expect.element(masterRow.getByText("Master")).toBeVisible();

    const approvalTasks: BotTask[] = [
      makeTask({
        id: "t-approval",
        botId: workingBot.id,
        ordinal: 1,
        status: "awaiting_approval",
      }),
    ];
    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({
        bots: [masterBot, workingBot],
        tasks: approvalTasks,
      }),
    });

    await screen.rerender(
      <SidebarProvider>
        <div className="flex h-150">
          <GlobalNavigationRail botSection="bots" tasksAvailable onBotSectionChange={() => {}} />
          <div className="flex w-64 flex-col">
            <BotSidebar section="bots" onSectionChange={() => {}} />
          </div>
        </div>
      </SidebarProvider>,
    );

    expect(screen.container.querySelector('[data-bot-rail-status="approval"]')).not.toBeNull();
    const approvalRow = screen.getByRole("button", { name: "Worker · Needs approval" });
    await expect.element(approvalRow).toBeVisible();
    await expect.element(approvalRow.getByText("Needs approval")).toBeVisible();
    expect(approvalRow.element().querySelector('[data-bot-status-dot="approval"]')).not.toBeNull();
  });

  it("hides the integrated bots section inside Sidebar while thread search is active", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    localStorage.removeItem("t3code:sidebar:thread-search");
    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({
        bots: [makeBot({ id: "bot-search-check", name: "Helper Bot" })],
        tasks: [],
      }),
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="flex h-150 w-64 flex-col">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </div>
      </SidebarProvider>,
    );

    const botsSection = () => screen.container.querySelector("[data-sidebar-bots-section]");
    expect(botsSection()).not.toBeNull();
    await expect.element(screen.getByText("Helper Bot")).toBeVisible();

    const searchInput = screen.getByRole("combobox", { name: "Search threads" });
    await userEvent.fill(searchInput, "refactor");
    await vi.waitFor(() => {
      expect(botsSection()).toBeNull();
    });

    await userEvent.click(screen.getByRole("button", { name: "Clear thread search" }));
    await vi.waitFor(() => {
      expect(botsSection()).not.toBeNull();
    });
  });
});
