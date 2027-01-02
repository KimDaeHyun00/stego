import {
  BotError,
  BotId,
  BotRoutineId,
  BotSuggestionId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type Bot,
  type BotSuggestion,
  type BotTask,
  type ScopedThreadRef,
  type ServerProvider,
} from "@stego-dev/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState, type ReactNode } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render, type Screen } from "../../../test/render";
import { botPanelRef, selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { botComposerDraftKey, getBotDraft, patchBotDraft, type BotWaitShell } from "~/state/bots";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { toastManager } from "../ui/toast";
import { BotDetailView } from "./BotDetailView";
import type { BotsSearch } from "./BotsPage";
import { readRecordedSwarmRunIds, readSelectedSwarmRunId } from "./masterSwarm.logic";

const environmentId = EnvironmentId.make("env-test");
const botId = BotId.make("bot-master");
const projectId = ProjectId.make("project-test");
const instanceId = ProviderInstanceId.make("codex");
const taskId = BotTaskId.make("task-work");

const state = vi.hoisted(() => ({
  botsLiveRequest: { query: "botsLive" } as unknown,
  config: null as unknown,
  providers: [] as ReadonlyArray<ServerProvider> | undefined,
  enqueuePermission: true,
  startPermission: true,
  updatePermission: true,
  canWriteSettings: true,
  updateSettings: vi.fn(),
  startMasterSwarm: vi.fn(),
  updateBot: vi.fn(),
  deleteBot: vi.fn(),
  startSuggestion: vi.fn(),
  enqueue: vi.fn(),
  stopBot: vi.fn(),
  runRoutine: vi.fn(),
  onRetry: undefined as ((task: BotTask) => void) | undefined,
  tasks: [] as BotTask[],
  suggestions: [] as BotSuggestion[],
  shells: [] as BotWaitShell[],
  project: null as unknown,
  swarmCanOperate: null as boolean | null,
  onStartSwarm: undefined as
    | ((goal: string, attachments: ReadonlyArray<never>) => Promise<boolean>)
    | undefined,
  botOverrides: {} as Partial<Bot>,
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (atom: unknown) => {
    const key = (atom as { readonly atomKey?: string }).atomKey;
    if (key === "enqueue") return state.enqueuePermission;
    if (key === "start") return state.startPermission;
    if (key === "update") return state.updatePermission;
    if (key === "config") return state.config;
    if (key === "providers") return state.providers;
    return true;
  },
}));

vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  const command = (atomKey: string) => ({
    atomKey,
    permissionAtom: () => ({ atomKey }),
  });
  return {
    ...original,
    EMPTY_SERVER_PROVIDERS: [],
    serverEnvironment: {
      ...original.serverEnvironment,
      enqueueBotTask: command("enqueue"),
      cancelBotTask: command("cancel"),
      stopBot: command("stopBot"),
      approveBotTask: command("approve"),
      rejectBotTask: command("reject"),
      updateBot: command("update"),
      deleteBot: command("delete"),
      startMasterSwarm: command("start"),
      startBotSuggestion: command("startSuggestion"),
      runBotRoutineNow: command("runRoutine"),
      updateSettings: command("updateSettings"),
      configValueAtom: () => ({ atomKey: "config" }),
      providersValueAtom: () => ({ atomKey: "providers" }),
      botsLive: () => state.botsLiveRequest,
      providerPoolStates: () => ({ query: "providerPoolStates" }),
    },
  };
});

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: (request: unknown) => ({
    data:
      request === state.botsLiveRequest
        ? { tasks: state.tasks, bots: [], routines: [], suggestions: state.suggestions }
        : null,
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
}));

vi.mock("~/state/entities", () => ({
  useProject: () => state.project,
  useProjects: () => (state.project === null ? [] : [state.project]),
  useQuietThreadProjection: () => null,
  useQuietThreadShell: () => null,
  useQuietThreadShells: () => state.shells,
  useThreadShell: () => null,
}));

vi.mock("~/hooks/useSettings", async () => {
  const { DEFAULT_CLIENT_SETTINGS } = await import("@stego-dev/contracts/settings");
  const clientSettings = { ...DEFAULT_CLIENT_SETTINGS, panelAnimationDurationMs: 0 };
  return {
    useClientSettings: <T,>(selector?: (settings: typeof clientSettings) => T) =>
      selector ? selector(clientSettings) : clientSettings,
    useEnvironmentSettings: () => ({
      providerPools: {},
      providerInstances: {},
      projectSettingsOverrides: {},
    }),
  };
});

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (cmd: { readonly atomKey?: string } | undefined) =>
    cmd?.atomKey === "updateSettings"
      ? (payload: unknown) => state.updateSettings(payload)
      : cmd?.atomKey === "start"
        ? (payload: unknown) => state.startMasterSwarm(payload)
        : cmd?.atomKey === "startSuggestion"
          ? (payload: unknown) => state.startSuggestion(payload)
          : cmd?.atomKey === "update"
            ? (payload: unknown) => state.updateBot(payload)
            : cmd?.atomKey === "delete"
              ? (payload: unknown) => state.deleteBot(payload)
              : cmd?.atomKey === "enqueue"
                ? (payload: unknown) => state.enqueue(payload)
                : cmd?.atomKey === "runRoutine"
                  ? (payload: unknown) => state.runRoutine(payload)
                  : cmd?.atomKey === "stopBot"
                    ? (payload: unknown) => state.stopBot(payload)
                    : () => Promise.resolve({ _tag: "Success", value: undefined }),
}));

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => state.canWriteSettings,
}));

vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => () => Promise.resolve({ _tag: "Success", value: undefined }),
}));

vi.mock("~/state/threads", () => ({
  threadEnvironment: { interruptTurn: {} },
}));

vi.mock("~/state/liveSwarms", () => ({
  useBotSwarmSignals: () => new Map(),
  useHasLiveSwarms: () => false,
}));

vi.mock("~/state/environments", () => ({
  useConnectedEnvironmentIds: () => [environmentId],
  usePrimaryEnvironmentId: () => environmentId,
}));

vi.mock("./BotConversation", () => ({
  BotConversation: ({ onRetry }: { readonly onRetry?: typeof state.onRetry }) => {
    state.onRetry = onRetry;
    return <div data-testid="conversation-stub" />;
  },
}));
vi.mock("../chat/ChildThreadApprovals", () => ({
  ChildThreadApprovals: ({ threadRef }: { readonly threadRef: ScopedThreadRef }) => (
    <div data-testid="helper-approvals-stub">{threadRef.threadId}</div>
  ),
}));
vi.mock("./BotRoutineSummary", () => ({ BotRoutineSummary: () => null }));
vi.mock("./BotSettingsSheet", () => ({
  BotSettingsSheet: ({ startsOnName }: { readonly startsOnName?: boolean }) => {
    // The sheet, too, keeps what it was opened with.
    const [onName] = useState(startsOnName === true);
    return <div data-testid="settings-sheet-stub">{onName ? "on the name" : "from the top"}</div>;
  },
}));
vi.mock("./BotSwarmPanel", () => ({
  BotSwarmPanel: ({ canOperate }: { readonly canOperate: boolean }) => {
    state.swarmCanOperate = canOperate;
    return <div data-testid="swarm-panel-stub" style={{ width: 20, height: 20 }} />;
  },
}));
vi.mock("./BotWorkPanel", () => ({
  BotWorkPanel: () => <div data-testid="work-panel-stub" style={{ width: 20, height: 20 }} />,
}));
vi.mock("./BotRightPanel", () => ({ BotRightPanel: () => null }));
vi.mock("./BotComposer", () => ({
  BotComposer: ({
    onStartSwarm,
    runningTask,
    onStop,
  }: {
    readonly onStartSwarm?: typeof state.onStartSwarm;
    readonly runningTask: BotTask | null;
    readonly onStop: (task: BotTask) => void;
  }) => {
    state.onStartSwarm = onStartSwarm;
    return (
      <div data-testid="composer-stub">
        {runningTask === null ? null : (
          <button type="button" onClick={() => onStop(runningTask)}>
            {`Stop ${runningTask.id}`}
          </button>
        )}
      </div>
    );
  },
}));
vi.mock("./BotModelPicker", () => ({ BotModelPicker: () => null }));
vi.mock("./BotCharacterPicker", () => ({ BotCharacterPicker: () => null }));
vi.mock("./CreateBotDialog", () => ({
  CreateBotDialog: () => <div data-testid="copy-dialog-stub" />,
}));
vi.mock("./BotAvatar", () => ({
  BotAvatar: () => <span data-testid="bot-avatar-stub" />,
}));
vi.mock("./BotsPage", () => ({ rememberLastBotId: vi.fn() }));
vi.mock("../RightPanelSheet", () => ({
  RightPanelSheet: ({ children }: { readonly children?: ReactNode }) => (
    <div data-testid="right-panel-sheet-stub">{children}</div>
  ),
}));

function makeBot(): Bot {
  return {
    id: botId,
    name: "마스터",
    purpose: "팀을 이끄는 총괄 봇",
    avatarSeed: botId,
    avatarHue: 210,
    projectId,
    role: "master",
    modelSelection: { instanceId, model: "gpt-5.4" },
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
    ...state.botOverrides,
  };
}

function makeReadyProvider(): ServerProvider {
  return {
    driver: ProviderDriverKind.make("codex"),
    instanceId,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

function makeWorkTask(): BotTask {
  return {
    id: taskId,
    botId,
    ordinal: 1,
    prompt: "split the work",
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

function serverConfig(workflowsEnabled: boolean) {
  return {
    environment: { capabilities: { botTaskReplies: true, botDelete: true } },
    settings: { workflowsEnabled },
  };
}

function reset() {
  state.config = serverConfig(true);
  state.providers = [];
  state.enqueuePermission = true;
  state.startPermission = true;
  state.updatePermission = true;
  state.canWriteSettings = true;
  state.updateSettings.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.startMasterSwarm
    .mockReset()
    .mockResolvedValue({ _tag: "Success", value: { runId: "run-swarm-1" } });
  state.updateBot.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.deleteBot.mockReset();
  state.startSuggestion.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.enqueue
    .mockReset()
    .mockResolvedValue({ _tag: "Success", value: { task: { id: "task-again" } } });
  state.runRoutine.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.stopBot.mockReset().mockResolvedValue({ _tag: "Success", value: { stopped: 1 } });
  state.onRetry = undefined;
  state.tasks = [];
  state.suggestions = [];
  state.shells = [];
  state.project = {
    id: projectId,
    environmentId,
    title: "테스트 프로젝트",
    workspaceRoot: "C:\\repo",
    isScratch: false,
  };
  state.swarmCanOperate = null;
  state.onStartSwarm = undefined;
  state.botOverrides = {};
  patchBotDraft(botComposerDraftKey(environmentId, botId, "chat"), {
    text: "",
    cursor: 0,
    attachments: [],
    sending: false,
    preparing: false,
  });
  localStorage.clear();
  sessionStorage.clear();
  useRightPanelStore.setState({ byThreadKey: {} });
}

const searchParam = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

async function mountDetail({
  width = 390,
  search = {},
}: {
  readonly width?: number;
  readonly search?: Pick<BotsSearch, "task" | "panel" | "settings" | "action">;
} = {}): Promise<Screen> {
  await page.viewport(width, 800);
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const chatRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "_chat",
    component: () => <Outlet />,
  });
  const botsRoute = createRoute({
    getParentRoute: () => chatRoute,
    path: "bots",
    validateSearch: (raw: Record<string, unknown>) => ({
      environment: searchParam(raw.environment),
      bot: searchParam(raw.bot),
      task: searchParam(raw.task),
      panel:
        raw.panel === "work" || raw.panel === "changes" || raw.panel === "activity"
          ? raw.panel
          : undefined,
      settings: raw.settings === true ? true : undefined,
      action: raw.action === "rename" || raw.action === "copy" ? raw.action : undefined,
    }),
    component: () => (
      <div className="flex h-[700px] min-h-0 flex-col">
        <BotDetailView bot={makeBot()} environmentId={environmentId} />
      </div>
    ),
  });
  const settingsRoute = createRoute({
    getParentRoute: () => chatRoute,
    path: "settings",
    component: () => <Outlet />,
  });
  const labsRoute = createRoute({
    getParentRoute: () => settingsRoute,
    path: "labs",
    component: () => <div>labs settings</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      chatRoute.addChildren([botsRoute, settingsRoute.addChildren([labsRoute])]),
    ]),
    history: createMemoryHistory({
      initialEntries: [
        `/bots?${new URLSearchParams({
          environment: environmentId,
          bot: botId,
          ...(search.task === undefined ? {} : { task: search.task }),
          ...(search.panel === undefined ? {} : { panel: search.panel }),
          ...(search.settings === undefined ? {} : { settings: "true" }),
          ...(search.action === undefined ? {} : { action: search.action }),
        }).toString()}`,
      ],
    }),
    disableGlobalCatchBoundary: true,
  });
  await router.load();
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  const screen = await render(
    <>
      <RouterProvider router={router} />
      <ConfirmDialogHost />
    </>,
    { container, router: false },
  );
  return Object.assign(screen, { router }) as Screen;
}

const addressOf = (screen: Screen) => screen.router!.state.location.search as BotsSearch;

describe("BotDetailView actions of a menu", () => {
  it("opens the settings on the name when a menu elsewhere asked to rename the bot", async () => {
    reset();
    await using screen = await mountDetail({ search: { settings: true, action: "rename" } });
    // Taken out only at the end, it would close a modal that has opened over the page since.
    await expect.poll(() => addressOf(screen).action).toBeUndefined();
    await expect
      .element(screen.getByTestId("settings-sheet-stub"))
      .toHaveTextContent("on the name");
  });

  it("opens the bot's settings from its name in the header", async () => {
    reset();
    await using screen = await mountDetail();
    await userEvent.click(screen.getByRole("heading", { name: "마스터" }));
    await expect
      .element(screen.getByTestId("settings-sheet-stub"))
      .toHaveTextContent("from the top");
    expect(addressOf(screen).settings).toBe(true);
  });

  it("opens the copy dialog a menu elsewhere asked for, and drops it from the address", async () => {
    reset();
    await using screen = await mountDetail({ search: { action: "copy" } });
    await expect.element(screen.getByTestId("copy-dialog-stub")).toBeInTheDocument();
    await expect.poll(() => addressOf(screen).action).toBeUndefined();
  });

  it("says what goes with a bot, and shows it again when the server keeps it", async () => {
    const toast = vi.spyOn(toastManager, "add");
    onTestFinished(() => toast.mockRestore());
    reset();
    const heir: Bot = {
      ...makeBot(),
      id: BotId.make("bot-heir"),
      name: "보조",
      role: "teammate",
    };
    state.tasks = [makeWorkTask()];
    state.botsLiveRequest = Atom.make(
      AsyncResult.success({ bots: [makeBot(), heir], tasks: state.tasks }),
    );
    await using screen = await mountDetail();
    const deleteIt = async () => {
      await userEvent.click(screen.getByRole("button", { name: "Bot actions" }));
      await userEvent.click(page.getByRole("menuitem", { name: "Delete bot" }));
      const question = page.getByRole("alertdialog", { name: "Delete 마스터?" });
      await expect
        .element(question)
        .toMatchTextContent(/unfinished work, which stops\.\s+보조 takes over as captain\./);
      await userEvent.click(question.getByRole("button", { name: "Delete" }));
      await expect.element(question).not.toBeInTheDocument();
    };

    const refusal = Promise.withResolvers<unknown>();
    state.deleteBot.mockReturnValueOnce(refusal.promise);
    await deleteIt();
    expect(state.deleteBot).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { id: botId },
    });
    expect(addressOf(screen).bot).toBeUndefined();
    refusal.resolve(
      AsyncResult.failure(
        Cause.fail(new BotError({ message: "Stop the swarm first.", botId, reason: "busy" })),
      ),
    );
    await expect.poll(() => addressOf(screen).bot).toBe(botId);
    expect(toast).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "error", description: "Stop its work first." }),
    );

    state.deleteBot.mockResolvedValueOnce(
      AsyncResult.success({ id: botId, alsoMoved: { ...heir, role: "master" } }),
    );
    await deleteIt();
    expect(addressOf(screen).bot).toBeUndefined();
    expect(toast).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "success",
        title: "마스터 was deleted.",
        description: "보조 is now the captain of 테스트 프로젝트.",
      }),
    );
  });
});

describe("BotDetailView requests after a turn", () => {
  it("shows what a helper asks for above the composer once no turn of its chat runs", async () => {
    reset();
    const threadId = ThreadId.make("thread-chat");
    const turn: BotTask = { ...makeWorkTask(), kind: "chat", threadId };
    state.shells = [
      {
        id: threadId,
        environmentId,
        botId,
        latestRun: { status: "completed" } as BotWaitShell["latestRun"],
        hasPendingApprovals: false,
        hasPendingUserInput: false,
        pendingSubagentRequest: "approval",
      },
    ];
    {
      state.tasks = [turn];
      await using screen = await mountDetail();
      await expect.element(screen.getByTestId("composer-stub")).toBeInTheDocument();
      expect(screen.getByTestId("helper-approvals-stub").query()).toBeNull();
    }
    state.tasks = [{ ...turn, status: "done" }];
    await using screen = await mountDetail();
    await expect.element(screen.getByTestId("helper-approvals-stub")).toHaveTextContent(threadId);
  });
});

describe("BotDetailView trying again", () => {
  it("starts a routine again as one, and never sends its words as the owner's", async () => {
    reset();
    const failed: BotTask = { ...makeWorkTask(), status: "failed" };
    const routineId = BotRoutineId.make("routine-written-by-a-bot");
    state.tasks = [failed];
    await using screen = await mountDetail();
    await expect.element(screen.getByTestId("conversation-stub")).toBeInTheDocument();

    state.onRetry!({ ...failed, routineId });
    await expect
      .poll(() => state.runRoutine.mock.calls)
      .toEqual([[{ environmentId, input: { id: routineId } }]]);
    expect(state.enqueue).not.toHaveBeenCalled();

    state.onRetry!(failed);
    await expect.poll(() => state.enqueue).toHaveBeenCalledOnce();
    expect(state.runRoutine).toHaveBeenCalledOnce();
  });
});

describe("BotDetailView stopping work", () => {
  it("leaves the composer its Stop while the work it stopped is still there", async () => {
    reset();
    state.tasks = [{ ...makeWorkTask(), threadId: ThreadId.make("thread-work") }];
    await using screen = await mountDetail();
    const stop = screen.getByRole("button", { name: `Stop ${taskId}` });
    await userEvent.click(stop);
    expect(stop.query()).not.toBeNull();
  });

  it("stops one job with all that came of it, or everything there is", async () => {
    reset();
    state.config = {
      ...serverConfig(true),
      environment: { capabilities: { botTaskReplies: true, botStop: true } },
    };
    state.tasks = [
      { ...makeWorkTask(), threadId: ThreadId.make("thread-work") },
      { ...makeWorkTask(), id: BotTaskId.make("task-next"), ordinal: 2, status: "queued" },
    ];
    await using screen = await mountDetail();
    await userEvent.click(screen.getByRole("button", { name: `Stop ${taskId}` }));
    await userEvent.click(screen.getByRole("button", { name: "Stop all" }));
    expect(state.stopBot.mock.calls).toEqual([
      [{ environmentId, input: { id: botId, taskId } }],
      [{ environmentId, input: { id: botId } }],
    ]);
  });
});

describe("BotDetailView swarm availability", () => {
  it("keeps the toggle usable when workflows are off and links to the workflows lab setting", async () => {
    reset();
    state.config = serverConfig(false);
    await using screen = await mountDetail();
    const user = userEvent.setup();

    const swarmToggle = screen.getByRole("button", { name: "Swarm" });
    const chatToggle = screen.getByRole("button", { name: "Chat" });
    await expect.element(swarmToggle).toBeVisible();
    await expect.element(chatToggle).toBeVisible();
    expect(swarmToggle.element()).not.toBeDisabled();
    expect(chatToggle.element()).not.toBeDisabled();

    await user.click(swarmToggle);

    await expect.element(screen.getByText("Turn on Workflows to use Swarm")).toBeVisible();
    await expect.element(screen.getByText(/background workflow engine/)).toBeVisible();
    const enableButton = screen.getByRole("button", { name: /Turn on Workflows/ });
    await expect.element(enableButton).toBeVisible();
    const link = screen.getByRole("link", { name: /Open Workflows settings/ });
    await expect.element(link).toBeVisible();
    const anchor = link.element();
    if (!(anchor instanceof HTMLAnchorElement)) throw new Error("settings action is not a link");
    const href = new URL(anchor.href);
    expect(href.pathname).toBe("/settings/labs");
    expect(href.searchParams.get("machine")).toBe(environmentId);
    expect(href.hash).toBe("#workflows-beta");
    expect(screen.container.querySelector("[data-testid='swarm-panel-stub']")).toBeNull();
    expect(screen.container.textContent).not.toContain("Start swarm");

    await user.click(enableButton);
    expect(state.updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: { patch: { workflowsEnabled: true } },
    });
  });

  it("hides the one-click Workflows enable button when the session lacks settings write scope", async () => {
    reset();
    state.config = serverConfig(false);
    state.canWriteSettings = false;
    await using screen = await mountDetail();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Swarm" }));

    await expect.element(screen.getByText("Turn on Workflows to use Swarm")).toBeVisible();
    await expect.element(screen.getByText(/Settings → Labs → Workflows/)).toBeVisible();
    expect(screen.getByRole("button", { name: /Turn on Workflows/ }).query()).toBeNull();
    await expect
      .element(screen.getByRole("link", { name: /Open Workflows settings/ }))
      .toBeVisible();
  });

  it("uses 44px touch targets for the narrow surface toggle", async () => {
    reset();
    state.config = serverConfig(false);
    await using screen = await mountDetail({ width: 390 });

    for (const name of ["Swarm", "Chat"] as const) {
      const toggle = screen.getByRole("button", { name });
      await expect.element(toggle).toBeVisible();
      const rect = toggle.element().getBoundingClientRect();
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.width).toBeGreaterThanOrEqual(44);
    }
  });

  it("does not expose the swarm composer while the server config is still loading", async () => {
    reset();
    state.config = null;
    await using screen = await mountDetail();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Swarm" }));

    await expect.element(screen.getByText("Loading workflow settings…")).toBeVisible();
    expect(screen.container.querySelector("[data-testid='swarm-panel-stub']")).toBeNull();
    expect(screen.container.textContent).not.toContain("Start swarm");
  });

  it("checks startMasterSwarm permission for the swarm surface rather than enqueueBotTask", async () => {
    reset();
    state.config = serverConfig(true);
    state.enqueuePermission = false;
    state.startPermission = true;
    await using screen = await mountDetail();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Swarm" }));

    await expect.element(screen.getByTestId("swarm-panel-stub")).toBeVisible();
    expect(state.swarmCanOperate).toBe(true);
  });

  it("closes a stale work panel when switching to swarm without clearing the chat draft", async () => {
    reset();
    state.config = serverConfig(true);
    state.tasks = [makeWorkTask()];
    const draftKey = botComposerDraftKey(environmentId, botId, "chat");
    patchBotDraft(draftKey, { text: "keep this draft", cursor: 15 });
    await using screen = await mountDetail({
      search: { task: taskId, panel: "work" },
    });
    const user = userEvent.setup();

    await expect.element(screen.getByTestId("work-panel-stub")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Swarm" }));

    await expect.element(screen.getByTestId("swarm-panel-stub")).toBeVisible();
    await expect
      .poll(() => screen.container.querySelector("[data-testid='work-panel-stub']"), {
        timeout: 3000,
      })
      .toBeNull();
    const router = (screen as Screen).router;
    expect(router?.state.location.search).not.toHaveProperty("panel");
    expect(getBotDraft(draftKey).text).toBe("keep this draft");
  });

  it("uses an inline work panel at a 696px detail container without overlapping chat", async () => {
    reset();
    state.tasks = [makeWorkTask()];
    await using screen = await mountDetail({
      width: 696,
      search: { task: taskId, panel: "work" },
    });

    await expect.element(screen.getByTestId("work-panel-stub")).toBeVisible();
    expect(screen.container.querySelector("[data-testid='right-panel-sheet-stub']")).toBeNull();
    const panel = screen.container.querySelector<HTMLElement>("[data-bot-work-panel]");
    const main = screen.container.querySelector<HTMLElement>("[data-bot-detail-main]");
    if (panel === null || main === null) throw new Error("inline work panel layout is missing");
    const panelRect = panel.getBoundingClientRect();
    const mainRect = main.getBoundingClientRect();
    const composerRect = screen.getByTestId("composer-stub").element().getBoundingClientRect();
    expect(panelRect.width).toBeGreaterThanOrEqual(280);
    expect(mainRect.width).toBeGreaterThanOrEqual(400);
    expect(panelRect.left).toBeGreaterThanOrEqual(mainRect.right - 0.5);
    expect(composerRect.right).toBeLessThanOrEqual(panelRect.left + 0.5);
  });

  it.each(["task", "chat"] as const)(
    "opens the work panel of a %s turn as a sheet at a 390px detail container",
    async (kind) => {
      reset();
      state.tasks = [{ ...makeWorkTask(), kind }];
      await using screen = await mountDetail({
        width: 390,
        search: { task: taskId, panel: "work" },
      });

      await expect.element(screen.getByTestId("work-panel-stub")).toBeVisible();
      expect(screen.container.querySelector("[data-bot-work-panel]")).toBeNull();
      expect(
        screen.container.querySelector("[data-testid='right-panel-sheet-stub']"),
      ).not.toBeNull();
    },
  );

  it("shows a file from a message in place of the work panel, and the work again after it", async () => {
    reset();
    const threadId = ThreadId.make("thread-work");
    const panelRef = botPanelRef(environmentId, botId);
    state.tasks = [{ ...makeWorkTask(), threadId }];
    await using screen = await mountDetail({
      width: 1000,
      search: { task: taskId, panel: "work" },
    });
    const work = screen.getByTestId("work-panel-stub");
    // A message opens its files for the thread the bot wrote it in.
    const openReport = () =>
      act(() =>
        useRightPanelStore.getState().openFile({ environmentId, threadId }, "docs/report.pdf"),
      );
    await expect.element(work).toBeVisible();

    await openReport();
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, panelRef),
    ).toMatchObject({ kind: "file", relativePath: "docs/report.pdf" });
    await expect.element(work).not.toBeInTheDocument();

    await act(() => useRightPanelStore.getState().close(panelRef));
    await expect.element(work).toBeVisible();

    await openReport();
    await expect.element(work).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "View work detail" }));
    await expect.element(work).toBeVisible();
  });

  it("auto-enables workflows before calling startMasterSwarm from master chat and switches to the swarm view", async () => {
    reset();
    state.config = serverConfig(false);
    state.providers = [makeReadyProvider()];
    const callOrder: string[] = [];
    state.updateSettings.mockImplementation(async () => {
      callOrder.push("updateSettings");
      return { _tag: "Success", value: undefined };
    });
    state.startMasterSwarm.mockImplementation(async () => {
      callOrder.push("startMasterSwarm");
      return { _tag: "Success", value: { runId: "run-auto-1" } };
    });

    await using screen = await mountDetail();
    expect(state.onStartSwarm).toBeTypeOf("function");

    const started = await state.onStartSwarm!("병렬로 테스트 작성해줘", []);
    expect(started).toBe(true);
    expect(callOrder).toEqual(["updateSettings", "startMasterSwarm"]);
    expect(state.updateSettings).toHaveBeenCalledWith({
      environmentId,
      input: { patch: { workflowsEnabled: true } },
    });
    expect(state.startMasterSwarm).toHaveBeenCalledWith({
      environmentId,
      input: {
        botId,
        request: "병렬로 테스트 작성해줘",
        baseRef: "HEAD",
        idempotencyKey: expect.any(String),
      },
    });
    await expect.element(screen.getByTestId("swarm-panel-stub")).toBeVisible();
    expect(readRecordedSwarmRunIds(environmentId, botId).has("run-auto-1")).toBe(true);
    expect(readSelectedSwarmRunId(environmentId, botId)).toBe("run-auto-1");
  });

  it("reuses a remembered baseRef when starting a swarm from master chat", async () => {
    reset();
    state.config = serverConfig(true);
    state.providers = [makeReadyProvider()];
    localStorage.setItem(`t3code:bots:swarm-baseref:${environmentId}:${botId}`, "origin/main");

    await using screen = await mountDetail();
    const started = await state.onStartSwarm!("프론트엔드 리팩터링", []);
    expect(started).toBe(true);
    expect(state.updateSettings).not.toHaveBeenCalled();
    expect(state.startMasterSwarm).toHaveBeenCalledWith({
      environmentId,
      input: {
        botId,
        request: "프론트엔드 리팩터링",
        baseRef: "origin/main",
        idempotencyKey: expect.any(String),
      },
    });
    await expect.element(screen.getByTestId("swarm-panel-stub")).toBeVisible();
  });

  it("shows a warning toast instead of starting when workflows are off without settings write scope, project is unbound, or model is missing", async () => {
    const toastSpy = vi.spyOn(toastManager, "add");
    onTestFinished(() => {
      toastSpy.mockRestore();
    });

    reset();
    state.config = serverConfig(false);
    state.providers = [makeReadyProvider()];
    state.canWriteSettings = false;
    {
      await using _screen = await mountDetail();
      expect(await state.onStartSwarm!("목표 1", [])).toBe(false);
      expect(state.updateSettings).not.toHaveBeenCalled();
      expect(state.startMasterSwarm).not.toHaveBeenCalled();
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: expect.stringContaining("Workflows are off"),
        }),
      );
    }

    toastSpy.mockClear();
    reset();
    state.config = serverConfig(true);
    state.providers = [makeReadyProvider()];
    state.project = null;
    {
      await using _screen = await mountDetail();
      expect(await state.onStartSwarm!("목표 2", [])).toBe(false);
      expect(state.startMasterSwarm).not.toHaveBeenCalled();
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: expect.stringContaining("not bound to a project"),
        }),
      );
    }

    toastSpy.mockClear();
    reset();
    state.config = serverConfig(true);
    state.providers = [makeReadyProvider()];
    state.botOverrides = { modelSelection: null };
    {
      await using _screen = await mountDetail();
      expect(await state.onStartSwarm!("목표 3", [])).toBe(false);
      expect(state.startMasterSwarm).not.toHaveBeenCalled();
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: expect.stringContaining("needs a model selection"),
        }),
      );
    }
  });

  it("saves the steps of a proposed skill as the owner rewrote them, without its header", async () => {
    reset();
    const id = BotSuggestionId.make("suggestion-skill");
    state.suggestions = [
      {
        id,
        botId,
        title: "Weekly report",
        why: "It came up twice.",
        ask: "Weekly report",
        link: null,
        learn: {
          file: "skill",
          skill: "weekly-report",
          before: null,
          after:
            "---\nname: weekly-report\ndescription: The week on a page\n---\n\nRead the log.\n",
          forTaskId: taskId,
        },
        status: "pending",
        createdAt: "2026-01-02T00:00:00.000Z",
        decidedAt: null,
      },
    ];
    await using screen = await mountDetail();

    const card = screen.getByRole("region", {
      name: "마스터 wants to learn a skill: weekly-report",
    });
    await expect.element(card.getByText("The week on a page")).toBeVisible();
    await userEvent.click(card.getByRole("button", { name: "Edit" }));
    const editor = card.getByRole("textbox", { name: "Text to save" });
    await expect.element(editor).toHaveValue("Read the log.");
    await userEvent.fill(editor, "Read the log.\nWrite one page.\n");
    await userEvent.click(card.getByRole("button", { name: "Save", exact: true }));

    expect(state.startSuggestion).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { id, text: "Read the log.\nWrite one page." },
    });
  });
});
