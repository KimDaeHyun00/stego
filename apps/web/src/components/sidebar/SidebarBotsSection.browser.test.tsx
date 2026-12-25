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
import { act, render } from "../../../test/render";
import Sidebar from "../Sidebar";
import { BotSidebar } from "../bots/BotSidebar";
import { botPanelRef, selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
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

const shownBots = (container: Element, kind: "row" | "face") =>
  Array.from(container.querySelectorAll(`[data-sidebar-bot-${kind}]`), (element) =>
    element.getAttribute(`data-sidebar-bot-${kind}`),
  );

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

    await userEvent.click(createButton);
    await expect.element(page.getByRole("heading", { name: "Create a bot" })).toBeVisible();
  });

  it("gives a row to who waits or works and a face to who rests, and opens a bot where it waits", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    const masterBot = makeBot({ id: "bot-master", name: "Conductor", role: "master" });
    const workingBot = makeBot({ id: "bot-working", name: "Builder" });
    const answerBot = makeBot({ id: "bot-answer", name: "Reviewer" });
    const approvalBot = makeBot({ id: "bot-approval", name: "Deployer" });
    const approvalTask = makeTask({
      id: "task-approval",
      botId: approvalBot.id,
      ordinal: 1,
      status: "awaiting_approval",
    });
    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({
        bots: [workingBot, answerBot, approvalBot, masterBot],
        tasks: [
          approvalTask,
          makeTask({
            id: "task-answer",
            botId: answerBot.id,
            ordinal: 1,
            status: "done",
            outcome: "needs_input",
          }),
          makeTask({ id: "task-working", botId: workingBot.id, ordinal: 1, status: "active" }),
        ],
      }),
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="w-64">
          <SidebarBotsSection />
        </div>
      </SidebarProvider>,
    );

    expect(shownBots(screen.container, "row")).toEqual([
      "bot-approval",
      "bot-answer",
      "bot-working",
    ]);
    expect(shownBots(screen.container, "face")).toEqual(["bot-master"]);
    const approvalRow = screen.getByRole("button", { name: "Deployer, Needs approval" });
    await expect.element(approvalRow.getByText("Needs approval")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Reviewer, Answer needed" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Builder, Working" }).getByText("Run checks"))
      .toBeVisible();

    const navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    await userEvent.click(approvalRow);
    expect(navigateSpy).toHaveBeenLastCalledWith({
      to: "/bots",
      search: { environment: ENV_ID, bot: approvalBot.id, task: approvalTask.id },
    });
    await userEvent.click(screen.getByRole("button", { name: "Conductor" }));
    expect(navigateSpy).toHaveBeenLastCalledWith({
      to: "/bots",
      search: { environment: ENV_ID, bot: masterBot.id },
    });

    await userEvent.click(screen.getByTestId("sidebar-bots-create"));
    await expect.element(page.getByRole("heading", { name: "Create a bot" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Cancel" }));

    // The counts stand in for the rows that a folded section hides.
    expect(screen.container.querySelector('[data-testid="sidebar-bots-urgent-badge"]')).toBeNull();
    const toggle = screen.getByTestId("sidebar-bots-toggle");
    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByTestId("sidebar-bots-urgent-badge")).toHaveTextContent("2");
    await expect.element(screen.getByTestId("sidebar-bots-working-badge")).toHaveTextContent("1");
    expect(shownBots(screen.container, "row")).toEqual([]);
    expect(localStorage.getItem(SIDEBAR_BOTS_EXPANDED_KEY)).toBe("false");

    await userEvent.click(toggle);
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    expect(localStorage.getItem(SIDEBAR_BOTS_EXPANDED_KEY)).toBe("true");
  });

  it("opens a bot's settings in place of the files left open beside its conversation", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    const bot = makeBot({ id: "bot-files", name: "Keeper" });
    const panelRef = botPanelRef(ENV_ID, bot.id);
    mockBotsState({ environmentId: ENV_ID, query: makeQueryResult({ bots: [bot], tasks: [] }) });
    useRightPanelStore.setState({ byThreadKey: {} });
    useRightPanelStore.getState().openFile(panelRef, "docs/report.pdf");

    await using screen = await render(
      <SidebarProvider>
        <SidebarBotsSection />
      </SidebarProvider>,
    );
    const navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    await userEvent.click(screen.getByRole("button", { name: "Keeper" }), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: "Bot settings" }));

    expect(navigateSpy).toHaveBeenLastCalledWith({
      to: "/bots",
      search: { environment: ENV_ID, bot: bot.id, settings: true },
    });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, panelRef).isOpen,
    ).toBe(false);
  });

  it("keeps a large team to five rows and one line of faces, with new replies in front", async () => {
    localStorage.removeItem(SIDEBAR_BOTS_EXPANDED_KEY);
    const working = Array.from({ length: 6 }, (_, index) =>
      makeBot({ id: `bot-working-${index}`, name: `Working ${index}` }),
    );
    const resting = Array.from({ length: 8 }, (_, index) =>
      makeBot({ id: `bot-resting-${index}`, name: `Resting ${index}` }),
    );
    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({
        bots: [...working, ...resting],
        tasks: [
          ...working.map((bot, index) =>
            makeTask({ id: `t-work-${index}`, botId: bot.id, ordinal: 1, status: "active" }),
          ),
          makeTask({
            id: "t-new-reply",
            botId: resting[7]!.id,
            ordinal: 1,
            status: "done",
            completedAt: "2999-01-01T00:00:00.000Z",
          }),
        ],
      }),
    });

    await using screen = await render(
      <SidebarProvider>
        <div className="w-60">
          <SidebarBotsSection />
        </div>
      </SidebarProvider>,
    );

    expect(shownBots(screen.container, "row")).toEqual([
      "bot-resting-7",
      ...working.slice(0, 4).map((bot) => bot.id),
    ]);
    expect(shownBots(screen.container, "face")).toEqual([
      "bot-resting-0",
      "bot-resting-1",
      "bot-resting-2",
      "bot-resting-3",
    ]);
    await expect
      .element(screen.getByRole("button", { name: "Resting 7, 1 new reply" }))
      .toBeVisible();

    const navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    const viewAll = screen.getByRole("button", { name: "View all 14 bots" });
    expect(viewAll.elements()).toHaveLength(2);
    for (const button of viewAll.all()) {
      await userEvent.click(button);
      expect(navigateSpy).toHaveBeenLastCalledWith({
        to: "/bots",
        search: { environment: ENV_ID },
      });
    }
  });

  it("renders consistent status dots and captain badges in BotSidebar and GlobalNavigationRail", async () => {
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
    const workerRow = screen.getByRole("button", { name: "Worker, Working" });
    await expect.element(workerRow).toBeVisible();
    // A working bot types; its row says what it is working on.
    await expect.element(workerRow.getByText("Run checks")).toBeVisible();

    const masterRow = screen.getByRole("button", { name: "Conductor, Captain" });
    await expect.element(masterRow).toBeVisible();
    await expect.element(masterRow.getByText("Captain", { exact: true })).toBeVisible();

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
    const approvalRow = screen.getByRole("button", { name: "Worker, Needs approval" });
    await expect.element(approvalRow).toBeVisible();
    await expect.element(approvalRow.getByText("Needs approval")).toBeVisible();
    expect(approvalRow.element().querySelector('[data-mark="approve"]')).not.toBeNull();
  });

  it("folds a project in BotSidebar, says what it hides, and opens it for a bot reached from elsewhere", async () => {
    localStorage.removeItem("t3code:bot-sidebar:closed-projects");
    const captain = makeBot({ id: "bot-captain", name: "Conductor", role: "master" });
    const worker = makeBot({ id: "bot-worker", name: "Worker" });
    mockBotsState({
      environmentId: ENV_ID,
      query: makeQueryResult({
        bots: [captain, worker],
        tasks: [makeTask({ id: "t-work", botId: worker.id, ordinal: 1, status: "active" })],
      }),
    });
    const sidebar = () => (
      <SidebarProvider>
        <div className="flex h-150 w-64 flex-col">
          <BotSidebar section="bots" onSectionChange={() => {}} />
        </div>
      </SidebarProvider>
    );
    await using screen = await render(sidebar(), { router: "/bots" });
    const folder = screen.getByRole("button", { name: /^Personal workspace/ });
    const captainRow = screen.getByRole("button", { name: "Conductor, Captain" });
    await expect.element(captainRow).toBeVisible();

    await userEvent.click(folder);
    await expect.element(captainRow).not.toBeInTheDocument();
    await expect.element(folder).toHaveAccessibleName(/working/);
    // The pointer is on the row, where the button to add a bot covers the count.
    await expect.element(folder.getByText("2", { exact: true })).toBeInTheDocument();
    await expect.element(folder).not.toHaveAttribute("aria-current");

    await act(() => screen.router!.navigate({ to: "/bots", search: { bot: captain.id } as never }));
    await expect.element(captainRow).toHaveAttribute("aria-current", "page");

    // Closed around the open bot it stays closed, also when the sidebar comes back.
    await userEvent.click(folder);
    await screen.rerender(null);
    await screen.rerender(sidebar());
    await expect.element(folder).toHaveAttribute("aria-expanded", "false");
    await expect.element(folder).toHaveAttribute("aria-current", "true");

    // A search looks into closed projects too.
    const search = screen.getByRole("searchbox", { name: "Search bots" });
    await userEvent.fill(search, "conduct");
    await expect.element(captainRow).toBeVisible();
    await userEvent.clear(search);
    await expect.element(captainRow).not.toBeInTheDocument();

    // The arrow keys open it and step in, as in the code sidebar.
    await act(() => (folder.element() as HTMLElement).focus());
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(folder).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(captainRow).toHaveFocus();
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
