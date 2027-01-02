import {
  BotId,
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type Bot,
} from "@stego-dev/contracts";
import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/shell";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { BotLookAroundPage } from "./BotLookAroundPage";

const environmentId = EnvironmentId.make("env-test");
const botId = BotId.make("bot-ada");
const scanThreadId = ThreadId.make("thread-scan-1");
const approvalRequestId = RuntimeRequestId.make("req-approval-1");

const mocks = vi.hoisted(() => ({
  shells: [] as EnvironmentThreadShell[],
  pendingApprovals: [] as ReadonlyArray<{
    readonly requestId: RuntimeRequestId;
    readonly requestKind: "command";
    readonly detail?: string;
    readonly reason?: string;
    readonly responseCapability: "live" | "not_resumable";
  }>,
  respondToApproval: vi.fn(async () => undefined),
  interruptTurn: vi.fn(async () => ({ _tag: "Success", value: undefined })),
  runNow: vi.fn(async () => ({ _tag: "Success", value: { started: true } })),
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: () => null,
}));

vi.mock("~/state/entities", () => ({
  useQuietThreadShells: () => mocks.shells,
  useQuietThreadProjection: () => null,
}));

vi.mock("~/state/query", () => ({
  useEnvironmentQuery: () => ({
    data: { tasks: [], bots: [], routines: [] },
    dataUpdatedAt: 0,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
  }),
}));

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
}));

vi.mock("~/state/server", async (importOriginal) => {
  const original = await importOriginal<typeof import("~/state/server")>();
  return {
    ...original,
    serverEnvironment: {
      ...original.serverEnvironment,
      updateBot: { label: "updateBot" },
      runBotLookAroundNow: { label: "runBotLookAroundNow" },
      botsLive: () => ({ query: "botsLive" }),
      configValueAtom: () => ({ atomKey: "config" }),
    },
  };
});

vi.mock("~/state/threads", () => ({
  threadEnvironment: {
    interruptTurn: { label: "interruptTurn" },
  },
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly label?: string }) =>
    command?.label === "runBotLookAroundNow"
      ? mocks.runNow
      : async () => ({ _tag: "Success", value: undefined }),
}));

vi.mock("~/state/use-orchestration-command", () => ({
  useOrchestrationCommand: () => mocks.interruptTurn,
}));

vi.mock("~/composerDraftStore", () => ({
  useComposerDraftStore: () => () => undefined,
}));

vi.mock("../chat/usePendingThreadRequests", () => ({
  usePendingThreadRequests: () => ({
    pendingApprovals: mocks.pendingApprovals,
    pendingUserInputs: [],
    activePendingUserInput: null,
    activePendingIsResponding: false,
    respondingRequestIds: [],
    onRespondToApproval: mocks.respondToApproval,
    onSelectActivePendingUserInputOption: vi.fn(),
    onAdvanceActivePendingUserInput: vi.fn(),
    onAdvanceActivePendingUserInputStable: vi.fn(),
    onDismissUserInput: vi.fn(),
    onChangeActivePendingUserInputCustomAnswer: vi.fn(),
    onPreviousActivePendingUserInputQuestion: vi.fn(),
  }),
  usePendingUserInputDraft: () => ({
    activePendingDraftAnswers: {},
    activePendingQuestionIndex: 0,
    activePendingProgress: null,
    activePendingResolvedAnswers: null,
  }),
}));

function makeBot(): Bot {
  return {
    id: botId,
    name: "Ada",
    purpose: "Check open items",
    avatarSeed: "bot-ada",
    avatarHue: 200,
    projectId: ProjectId.make("project-test"),
    role: "teammate",
    modelSelection: null,
    planGate: false,
    reviewGate: false,
    runtimeMode: "approval-required",
    lookAround: {
      enabled: true,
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
}

function makeScanShell(overrides: Partial<EnvironmentThreadShell>): EnvironmentThreadShell {
  return {
    id: scanThreadId,
    environmentId,
    botId,
    title: "Ada: looking around",
    latestRun: { status: "running" } as EnvironmentThreadShell["latestRun"],
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    updatedAt: "2026-06-01T08:00:00.000Z",
    createdAt: "2026-06-01T08:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    ...overrides,
  } as EnvironmentThreadShell;
}

function resetMocks() {
  mocks.shells = [];
  mocks.pendingApprovals = [];
  mocks.respondToApproval.mockClear();
  mocks.interruptTurn.mockClear();
  mocks.runNow.mockClear();
}

describe("BotLookAroundPage", () => {
  it("shows running scan status, cancel action, and blocks rerun while scanning", async () => {
    resetMocks();
    mocks.shells = [makeScanShell({ latestRun: { status: "running" } as never })];
    await using screen = await render(
      <BotLookAroundPage environmentId={environmentId} bot={makeBot()} editable />,
      { router: "/bots" },
    );

    await expect.element(screen.getByText("Scanning").first()).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Open scan thread" })).toBeVisible();
    const cancelButton = screen.getByRole("button", { name: "Cancel scan" });
    await expect.element(cancelButton).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Scan in progress" })).toBeDisabled();

    await userEvent.click(cancelButton);
    expect(mocks.interruptTurn).toHaveBeenCalledWith({
      environmentId,
      input: { threadId: scanThreadId },
    });
    await expect.element(screen.getByText("Stopping…")).toBeVisible();
    await expect.element(cancelButton).toBeDisabled();
  });

  it("renders inline approval actions for pending scan approval requests", async () => {
    resetMocks();
    mocks.shells = [
      makeScanShell({
        latestRun: { status: "waiting" } as never,
        hasPendingApprovals: true,
      }),
    ];
    mocks.pendingApprovals = [
      {
        requestId: approvalRequestId,
        requestKind: "command",
        detail: "git status",
        reason: "Inspect working tree",
        responseCapability: "live",
      },
    ];
    await using screen = await render(
      <BotLookAroundPage environmentId={environmentId} bot={makeBot()} editable />,
      { router: "/bots" },
    );

    await expect.element(screen.getByText("Command needs approval")).toBeVisible();
    await expect.element(screen.getByText("Ada needs your permission")).toBeVisible();
    await expect.element(screen.getByText("git status")).toBeVisible();
    await expect.element(screen.getByText("Inspect working tree")).toBeVisible();

    const approveButton = screen.getByRole("button", { name: "Approve" });
    const declineButton = screen.getByRole("button", { name: "Decline" });
    await expect.element(approveButton).toBeVisible();
    await expect.element(declineButton).toBeVisible();

    await userEvent.click(approveButton);
    expect(mocks.respondToApproval).toHaveBeenCalledWith(approvalRequestId, "accept");
  });

  it("re-enables Look now immediately after a scan is cancelled", async () => {
    resetMocks();
    mocks.shells = [makeScanShell({ latestRun: { status: "interrupted" } as never })];
    await using screen = await render(
      <BotLookAroundPage environmentId={environmentId} bot={makeBot()} editable />,
      { router: "/bots" },
    );

    await expect.element(screen.getByText("Cancelled")).toBeVisible();
    const rerunButton = screen.getByRole("button", { name: "Look now" });
    await expect.element(rerunButton).toBeEnabled();

    await userEvent.click(rerunButton);
    expect(mocks.runNow).toHaveBeenCalledWith({
      environmentId,
      input: { botId },
    });
  });
});
