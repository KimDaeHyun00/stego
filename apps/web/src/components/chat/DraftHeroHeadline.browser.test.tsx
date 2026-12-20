import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@stego-dev/client-runtime/environment";
import {
  BOT_LOOK_AROUND_DEFAULT,
  BotId,
  BotTaskId,
  ProjectId,
  WS_METHODS,
  type Bot,
  type BotTask,
} from "@stego-dev/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@stego-dev/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

function freshAtomRegistry(): Disposable {
  appAtomRegistry.reset();
  return { [Symbol.dispose]: () => appAtomRegistry.reset() };
}

it("starting without a project moves focus to the newly mounted No project trigger", async () => {
  using _atomRegistry = freshAtomRegistry();
  const scratchProjectId = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: scratchProjectId, title: "scratch" }],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratchProjectId }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const emptyDraft = DraftId.make("draft-scratch-focus-empty");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), emptyDraft);

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${emptyDraft}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const startScratchButton = page.getByRole("button", { name: "or start without a project" });
  await expect.element(startScratchButton).toBeVisible();
  startScratchButton.element().focus();
  await userEvent.keyboard("{Enter}");

  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  await vi.waitFor(() => {
    const trigger = document.querySelector<HTMLElement>("[data-draft-project-trigger]");
    expect(trigger?.textContent).toBe("No project");
    expect(document.activeElement).toBe(trigger);
  });
});

it("shows a pending bot decision on a new draft and opens its task destination", async () => {
  using _atomRegistry = freshAtomRegistry();
  const createdAt = "2026-01-01T09:00:00.000Z";
  const bot: Bot = {
    id: BotId.make("bot-inbox-release"),
    name: "Release bot",
    purpose: "Ship the release",
    avatarSeed: "seed",
    avatarHue: 240,
    projectId: PROJECT_ID,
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
  const task: BotTask = {
    id: BotTaskId.make("task-release-approval"),
    botId: bot.id,
    ordinal: 1,
    prompt: "Approve the release plan",
    status: "awaiting_approval",
    threadId: null,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind: "task",
    replyExcerpt: null,
    failureDetail: null,
    reviewRound: 0,
    createdAt,
    startedAt: createdAt,
    completedAt: null,
  };
  using _environment = installFakeEnvironment([]);
  using _botsRpc = answerRpc(WS_METHODS.botsSubscribe, () =>
    Stream.make({ bots: [bot], tasks: [task], routines: [], suggestions: [] }).pipe(
      Stream.concat(Stream.never),
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const draftId = DraftId.make("draft-inbox-decision-cue");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const cue = page.getByRole("button", { name: /Open next decision: Needs approval/ });
  await expect.element(cue).toBeVisible();
  await expect.element(cue.getByText("1 decision", { exact: true })).toBeVisible();
  await expect.element(cue.getByText("Needs approval", { exact: true })).toBeVisible();
  await expect
    .element(cue.getByText("Approve the release plan · Release bot", { exact: true }))
    .toBeVisible();

  await userEvent.click(cue);
  await vi.waitFor(() => {
    expect(router.state.location.pathname).toBe("/bots");
    expect(router.state.location.search).toEqual({
      environment: ENVIRONMENT_ID,
      bot: bot.id,
      task: task.id,
      panel: "work",
    });
  });
});
