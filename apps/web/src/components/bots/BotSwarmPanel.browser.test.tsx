import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Cause from "effect/Cause";
import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/shell";
import {
  BotId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderFailoverChainId,
  ProviderInstanceId,
  ProviderPoolId,
  ThreadId,
  type Bot,
  type ProviderFailoverChainConfig,
  type ProviderInstanceConfig,
  type ProviderPoolConfig,
  type ServerSettings,
  type WorkflowQuestion,
  type WorkflowRun,
  type WorkflowStep,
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

import { botComposerParentKey, clearSwarmDraft } from "~/state/bots";
import { act, render, type Screen } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { BotSwarmPanel } from "./BotSwarmPanel";
import { masterSwarmBotTag } from "./masterSwarm.logic";

const environmentId = EnvironmentId.make("env-test");
const botId = BotId.make("bot-master");
const projectId = ProjectId.make("project-test");
const instanceId = ProviderInstanceId.make("codex");
const driverKind = ProviderDriverKind.make("codex");

function makeSettingsAtom(
  overrides: {
    readonly providerInstances?: Record<string, ProviderInstanceConfig>;
    readonly providerPools?: Record<string, ProviderPoolConfig>;
    readonly providerFailoverChains?: Record<string, ProviderFailoverChainConfig>;
  } = {},
): Atom.Atom<ServerSettings | null> {
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    ...(overrides.providerInstances !== undefined
      ? {
          providerInstances: overrides.providerInstances as ServerSettings["providerInstances"],
        }
      : {}),
    ...(overrides.providerPools !== undefined
      ? { providerPools: overrides.providerPools as ServerSettings["providerPools"] }
      : {}),
    ...(overrides.providerFailoverChains !== undefined
      ? {
          providerFailoverChains:
            overrides.providerFailoverChains as ServerSettings["providerFailoverChains"],
        }
      : {}),
  };
  return Atom.make<ServerSettings | null>(settings);
}

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 0, minute)).toISOString();

const state = vi.hoisted(() => ({
  live: { query: "workflowsLive" },
  snapshot: { workflows: [], runs: [], questions: [] } as {
    workflows: ReadonlyArray<unknown>;
    runs: ReadonlyArray<WorkflowRun>;
    questions: ReadonlyArray<WorkflowQuestion>;
  },
  details: {} as Record<
    string,
    {
      run: WorkflowRun;
      steps: ReadonlyArray<WorkflowStep>;
      references: [];
      questions: [];
      children: [];
    }
  >,
  commands: [] as Array<unknown>,
  fail: null as string | null,
  confirmResult: true as boolean,
  confirmCalls: 0,
  settingsAtom: null as Atom.Atom<ServerSettings | null> | null,
  threadShells: {} as Record<string, EnvironmentThreadShell>,
}));
const canAct = Atom.make(true);
const defaultSettingsAtom = Atom.make<ServerSettings | null>(null);

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  const quietShellByKey = Atom.family((key: string) =>
    Atom.readable(() => state.threadShells[key] ?? null),
  );
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      quietThreadShellAtom: (ref: { readonly environmentId: string; readonly threadId: string }) =>
        quietShellByKey(`${ref.environmentId}\u0000${ref.threadId}`),
    },
  };
});

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      workflowsLive: (() => state.live) as never,
      settingsValueAtom: (() => state.settingsAtom ?? defaultSettingsAtom) as never,
      workflowRun: ((target: { readonly input: { readonly runId: string } }) =>
        target.input) as never,
      startMasterSwarm: {
        ...actual.serverEnvironment.startMasterSwarm,
        permissionAtom: () => canAct,
      },
      answerWorkflowQuestion: {
        ...actual.serverEnvironment.answerWorkflowQuestion,
        permissionAtom: () => canAct,
      },
      cancelWorkflowRun: {
        ...actual.serverEnvironment.cancelWorkflowRun,
        permissionAtom: () => canAct,
      },
      resumeWorkflowRun: {
        ...actual.serverEnvironment.resumeWorkflowRun,
        permissionAtom: () => canAct,
      },
    },
  };
});

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => {
    const answered = (data: unknown) => ({ data, error: null, isPending: false, refresh: vi.fn() });
    if (request === null) return answered(null);
    if (request === state.live) return answered(state.snapshot);
    const runId = (request as { runId?: string }).runId ?? "";
    const detail = state.details[runId];
    if (detail !== undefined) return answered(detail);
    return answered(null);
  }) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => (value: { readonly input: unknown }) => {
    state.commands.push(value.input);
    if (state.fail !== null) {
      return Promise.resolve(AsyncResult.failure(Cause.fail({ problem: state.fail })));
    }
    const input = value.input as { botId?: string };
    // The swarm start is the one command whose answer carries the new run's id.
    if (input.botId !== undefined) {
      return Promise.resolve(AsyncResult.success({ runId: "run-started" }));
    }
    return Promise.resolve(AsyncResult.success(undefined));
  }) as never,
}));

vi.mock(import("../../confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: () => {
    state.confirmCalls += 1;
    return Promise.resolve(state.confirmResult);
  },
}));

// The markdown renderer carries its own tests; here it is layout filler.
vi.mock("../ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div>{text}</div>,
}));

function makeBot(modelSelection: Bot["modelSelection"] = { instanceId, model: "gpt-5.4" }): Bot {
  return {
    id: botId,
    name: "마스터",
    purpose: "팀을 이끄는 총괄 봇",
    avatarSeed: botId,
    avatarHue: 210,
    projectId,
    role: "master",
    modelSelection,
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
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: null,
  };
}

function makeRun(
  runId: string,
  overrides: Partial<WorkflowRun> & { readonly tags?: ReadonlyArray<string> } = {},
): WorkflowRun {
  const { tags, ...rest } = overrides;
  return {
    runId,
    workflow: "stego-master-swarm",
    version: 1,
    title: `Master swarm for 마스터: work ${runId}`,
    status: "running",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    ...(tags === undefined ? {} : { tags }),
    startedAt: at(1),
    updatedAt: at(2),
    endedAt: null,
    ...rest,
  };
}

function makeStep(name: string, overrides: Partial<WorkflowStep> = {}): WorkflowStep {
  return {
    name,
    kind: "step",
    status: "completed",
    attempts: 1,
    detail: null,
    threadId: null,
    environmentId: null,
    result: null,
    said: null,
    startedAt: at(1),
    endedAt: at(2),
    ...overrides,
  };
}

const planResult = {
  concurrency: 2,
  jobs: [
    {
      id: "api-정리",
      instruction:
        "결제 API 엔드포인트의 입력 검증을 한 곳으로 모으고, 기존 동작이 깨지지 않는 회귀 테스트를 먼저 추가한다",
      paths: ["apps/server/src/payments"],
      acceptanceCriteria: ["결제 API 회귀 테스트가 통과한다"],
      dependsOn: [],
    },
    {
      id: "web-화면",
      instruction:
        "결제 내역 화면을 새 검증 규칙에 맞춰 고치고, 오류 문구가 한국어로 길어도 줄바꿈이 깨지지 않게 한다",
      paths: ["apps/web/src/payments"],
      acceptanceCriteria: ["390px와 900px 화면에서 가로 스크롤이 없다"],
      dependsOn: ["api-정리"],
    },
    {
      id: "정산-배치",
      instruction: "정산 배치가 새 검증 규칙을 쓰도록 옮기고 실패 시 재시도 가능하게 한다",
      paths: ["apps/server/src/settlement"],
      acceptanceCriteria: ["배치 단위 테스트가 통과한다"],
      dependsOn: ["web-화면"],
    },
  ],
};

const approvalPreviewBody = [
  "## Master swarm plan",
  "",
  '**Bot:** "마스터" ("bot-master")',
  '**Project:** "project-test"',
  '**Base ref:** "origin/main"',
  '**Model:** "devin" / "swe-2-1-max"',
  '**Model options:** [{"id":"reasoning","value":"high"}]',
  "**Concurrency:** 2",
  "",
  "**Request:**",
  "",
  "```text",
  "결제 모듈 리팩터링을 진행하려고 해. 입력 검증이 여러 곳에 흩어져 있어서 한 곳으로 모으고 싶고, 화면과 배치도 같이 맞춰야 해. 세 작업으로 나눠서 순서대로 진행해줘.",
  "```",
  "",
  "Workers start in separate worktrees from this base ref. Their work is not merged automatically.",
  "",
  "### Wave 1",
  "",
  '#### Job "api-정리"',
  "",
  "- Depends on: none",
  "- Owned paths:",
  '  - "apps/server/src/payments"',
  "- Acceptance criteria:",
  '  - "결제 API 회귀 테스트가 통과한다"',
  "- Instruction:",
  "",
  "```text",
  "결제 API 엔드포인트의 입력 검증을 한 곳으로 모으고, 기존 동작이 깨지지 않는 회귀 테스트를 먼저 추가한다",
  "```",
].join("\n");

const approvalPreviewBodyV2 = approvalPreviewBody.replace(
  "Workers start in separate worktrees from this base ref. Their work is not merged automatically.",
  "After approval, workers start in separate worktrees from this base ref. When every worker succeeds, the server creates one local integration branch and merges only each job's owned paths. It never pushes and never changes the source checkout, base branch, index, or worker worktrees. If any worker fails or is blocked, nothing is integrated.",
);

const approvalData = (approvalVersion: 1 | 2 = 1) => ({
  body: approvalVersion === 2 ? approvalPreviewBodyV2 : approvalPreviewBody,
  approvalVersion,
  autoIntegrate: approvalVersion === 2,
  bot: { id: botId, name: "마스터" },
  request:
    "결제 모듈 리팩터링을 진행하려고 해. 입력 검증이 여러 곳에 흩어져 있어서 한 곳으로 모으고 싶고, 화면과 배치도 같이 맞춰야 해. 세 작업으로 나눠서 순서대로 진행해줘.",
  project: "project-test",
  baseRef: "origin/main",
  model: {
    instanceId: "devin",
    model: "swe-2-1-max",
    options: [{ id: "reasoning", value: "high" }],
  },
  concurrency: 2,
  jobs: planResult.jobs,
  waves: [["api-정리"], ["web-화면"], ["정산-배치"]],
});

function approvalQuestion(
  runId: string,
  dataOverrides: Readonly<Record<string, unknown>> = {},
  approvalVersion: 1 | 2 = 1,
): WorkflowQuestion {
  return {
    runId,
    name: "approve-plan",
    request: {
      title: "Approve 3 master-swarm jobs?",
      choices: ["approve", "reject"],
      data: { ...approvalData(approvalVersion), ...dataOverrides },
    },
    kind: "master-swarm-plan",
    askedAt: at(3),
    thread: null,
  };
}

const successfulSwarmResult = (integration: unknown) => ({
  jobs: planResult.jobs.map((job) => ({
    id: job.id,
    outcome: "done",
    value: `${job.id} 완료`,
    thread: `thread-${job.id}`,
  })),
  integration,
});

function mountPanel({
  width,
  bot = makeBot(),
  block = {},
}: {
  readonly width: number;
  readonly bot?: Bot;
  readonly block?: {
    readonly canOperate?: boolean;
    readonly providersLoaded?: boolean;
    readonly noModelsConnected?: boolean;
    readonly withProject?: boolean;
  };
}): Promise<Screen> {
  const project = {
    id: projectId,
    environmentId,
    title: "테스트 프로젝트",
  } as never;
  return mountAt(width, (widthPx) => (
    <div style={{ width: `${widthPx}px`, height: "700px" }} className="flex min-h-0 flex-col">
      <BotSwarmPanel
        bot={bot}
        environmentId={environmentId}
        workspaceProject={block.withProject === false ? undefined : project}
        canOperate={block.canOperate ?? true}
        providersLoaded={block.providersLoaded ?? true}
        noModelsConnected={block.noModelsConnected ?? false}
        workspaceLabel="테스트 프로젝트"
        workspaceRoot={undefined}
        liveSwarms={false}
        workflows
        workflowsOff={null}
        asked={null}
        askedMember={null}
        onAsk={() => undefined}
      />
    </div>
  ));
}

async function mountAt(width: number, ui: (width: number) => React.ReactNode): Promise<Screen> {
  await page.viewport(width, 800);
  const rootRoute = createRootRoute();
  const botsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "bots",
    component: () => ui(width),
  });
  const threadsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "threads/$environmentId/$threadId",
    component: () => <div>thread evidence view</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([botsRoute, threadsRoute]),
    history: createMemoryHistory({ initialEntries: ["/bots"] }),
  });
  await router.load();
  const container = document.createElement("div");
  container.style.width = `${width}px`;
  const registry = AtomRegistry.make();
  const screen = await render(
    <RegistryContext.Provider value={registry}>
      <RouterProvider router={router} />
    </RegistryContext.Provider>,
    {
      container,
      router: false,
    },
  );
  const disposeScreen = screen[Symbol.asyncDispose].bind(screen);
  return Object.assign(screen, {
    router,
    async [Symbol.asyncDispose]() {
      try {
        await disposeScreen();
      } finally {
        registry.dispose();
      }
    },
  }) as Screen;
}

/** The row of one job, and the button that opens it. */
const jobRow = (screen: Screen, id: string) =>
  screen.container.querySelector<HTMLElement>(`#swarm-job-${CSS.escape(id)}`)!;
async function openJob(screen: Screen, id: string) {
  await vi.waitFor(() => expect(jobRow(screen, id)).not.toBeNull());
  await userEvent.click(jobRow(screen, id).querySelector("button")!);
}

function setThreadShell(shell: EnvironmentThreadShell) {
  state.threadShells[`${shell.environmentId}\u0000${shell.id}`] = shell;
}

function reset() {
  state.snapshot = { workflows: [], runs: [], questions: [] };
  state.details = {};
  state.commands = [];
  state.fail = null;
  state.confirmResult = true;
  state.confirmCalls = 0;
  state.settingsAtom = null;
  state.threadShells = {};
  localStorage.clear();
  sessionStorage.clear();
  clearSwarmDraft(botComposerParentKey(environmentId, botId));
}

describe("BotSwarmPanel", () => {
  it("starts a swarm from the composer with the exact command contract", async () => {
    reset();
    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();

    const baseRefInput = screen.getByLabelText("Base ref");
    const startButton = screen.getByRole("button", { name: /Start swarm/ });
    expect(
      baseRefInput.element().closest('[data-slot="input-group"]')?.getBoundingClientRect().width,
    ).toBeGreaterThanOrEqual(300);
    expect((baseRefInput.element() as HTMLInputElement).placeholder).toBe("origin/main");
    expect(startButton.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(startButton.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(44);

    await user.type(screen.getByLabelText("Swarm request"), "로그인 기능을 나눠서 구현해줘");
    await user.type(screen.getByLabelText("Base ref"), "origin/main");
    await user.click(screen.getByRole("button", { name: /Start swarm/ }));

    await expect.poll(() => state.commands.length, { timeout: 3000 }).toBe(1);
    const input = state.commands[0] as {
      botId: string;
      request: string;
      baseRef: string;
      idempotencyKey: string;
    };
    expect(input.botId).toBe(botId);
    expect(input.request).toBe("로그인 기능을 나눠서 구현해줘");
    expect(input.baseRef).toBe("origin/main");
    expect(typeof input.idempotencyKey).toBe("string");
    expect(input.idempotencyKey.length).toBeGreaterThan(8);
  });

  it("keeps the start button disabled until both request and base ref are there", async () => {
    reset();
    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();

    expect(screen.getByRole("button", { name: /Start swarm/ })).toBeDisabled();
    await user.type(screen.getByLabelText("Swarm request"), "작업");
    expect(screen.getByRole("button", { name: /Start swarm/ })).toBeDisabled();
    await user.type(screen.getByLabelText("Base ref"), "main");
    expect(screen.getByRole("button", { name: /Start swarm/ })).not.toBeDisabled();
  });

  it("lists only the runs provably the bot's own, never a foreign run", async () => {
    reset();
    const foreign = makeRun("run-foreign");
    const tagged = makeRun("run-tagged", { tags: [masterSwarmBotTag(botId)] });
    const otherBot = makeRun("run-other-bot", { tags: [masterSwarmBotTag("bot-other")] });
    state.snapshot = { workflows: [], runs: [foreign, tagged, otherBot], questions: [] };
    state.details = {
      [tagged.runId]: {
        run: tagged,
        steps: [],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({ width: 390 });
    await expect.element(screen.getByText(/work run-tagged/)).toBeVisible();
    expect(screen.container.textContent).not.toContain("work run-foreign");
    expect(screen.container.textContent).not.toContain("work run-other-bot");
  });

  it("summarizes mixed completed outcomes without raw json or false success", async () => {
    reset();
    const mixedResult = {
      jobs: [
        {
          id: "api-정리",
          outcome: "done",
          value: "검증을 한 곳으로 모았다",
          thread: "thread-api",
        },
        {
          id: "web-화면",
          outcome: "failed",
          reason: "could not start a worker",
          thread: "thread-web",
        },
        {
          id: "정산-배치",
          outcome: "blocked",
          reason: 'dependency "web-화면" failed',
        },
      ],
      integration: "not started: review each worktree and resolve conflicts manually",
    };
    const run = makeRun("run-finished", {
      title: "Master swarm for 마스터: 알림 설정 화면 분리",
      status: "completed",
      endedAt: at(4),
      result: mixedResult as never,
      tags: [masterSwarmBotTag(botId)],
    });
    // A list keeps only the first line of a long result, which cannot say how the run went.
    const cut = makeRun("run-cut", {
      title: "Master swarm for 마스터: 긴 보고서",
      status: "completed",
      endedAt: at(4),
      result: { jobs: JSON.stringify(mixedResult.jobs).slice(0, 60) } as never,
      tags: [masterSwarmBotTag(botId)],
    });
    state.snapshot = { workflows: [], runs: [run, cut], questions: [] };
    state.details = {
      [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();

    await expect.element(screen.getByText("알림 설정 화면 분리")).toBeVisible();
    const cutRow = screen.getByRole("button", { name: /긴 보고서/ }).element().textContent;
    expect(cutRow).toContain("Finished");
    expect(cutRow).not.toContain("Done");
    expect(screen.container.textContent).not.toContain("Master swarm for 마스터:");
    expect(screen.container.textContent).toContain("1 of 3 jobs done");
    expect(screen.container.textContent).not.toContain("3 of 3 jobs done");
    expect(screen.container.textContent).toContain("1 failed");
    expect(screen.container.textContent).toContain("1 blocked");
    expect(screen.container.textContent).not.toContain('"outcome"');
    expect(screen.container.textContent).not.toContain('"integration"');
    expect(screen.container.textContent).not.toContain(
      "not started: review each worktree and resolve conflicts manually",
    );

    await user.click(screen.getByText("알림 설정 화면 분리"));
    await expect
      .element(screen.getByRole("heading", { name: "Not everything got done" }))
      .toBeVisible();
    expect(screen.container.textContent).toContain("1 of 3 jobs done");
    expect(screen.container.textContent).toContain("web-화면");
    expect(screen.container.textContent).toContain("could not start a worker");
    expect(screen.container.textContent).toContain("정산-배치");
    expect(screen.container.textContent).toContain('dependency "web-화면" failed');
    expect(screen.container.textContent).toContain("blocked");
  });

  it("surfaces a v2 conflict integration count in the list and detail without raw json", async () => {
    reset();
    const integration = {
      status: "conflict",
      branch: null,
      commit: null,
      paths: [
        "apps/web/src/payments/shared-state.ts",
        "apps/web/src/payments/매우-긴-한글-결제-파일.tsx",
      ],
      reason:
        'overlapping worker edits: "api-정리" and "web-화면" both changed apps/web/src/payments/shared-state.ts',
    };
    const run = makeRun("run-integration-conflict", {
      title: "Master swarm for 마스터: 공통 결제 상태 정리",
      status: "completed",
      version: 2,
      endedAt: at(4),
      result: successfulSwarmResult(integration) as never,
      tags: [masterSwarmBotTag(botId)],
    });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();

    await expect.element(screen.getByText(/2 conflicting paths/)).toBeVisible();
    expect(screen.container.textContent).toContain("3 of 3 jobs done");

    await user.click(screen.getByText("공통 결제 상태 정리"));
    await expect
      .element(screen.getByRole("heading", { name: "The branches collide" }))
      .toBeVisible();
    const normalized = (screen.container.textContent ?? "").replace(/\s+/g, " ");
    expect(normalized).toContain("2 conflicting paths");
    expect(normalized).toContain("apps/web/src/payments/shared-state.ts");
    expect(normalized).toContain("apps/web/src/payments/매우-긴-한글-결제-파일.tsx");
    expect(normalized).toContain("overlapping worker edits");
    expect(normalized).toContain("Resolve the listed paths in the worker worktrees");
    expect(normalized).toContain("nothing was merged");
    expect(normalized).not.toContain('"status"');
    expect(normalized).not.toContain('"paths"');
    expect(normalized).not.toContain(JSON.stringify(integration));
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth + 1);
  });

  it("copies a merged integration branch and commit from the detail", async () => {
    reset();
    const branch =
      "stego/swarm-integration/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const commit = "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3";
    const integration = {
      status: "merged",
      branch,
      commit,
      paths: ["apps/server/src/payments/validation.ts", "apps/web/src/payments/history.tsx"],
      reason: null,
    };
    const run = makeRun("run-integration-merged", {
      title: "Master swarm for 마스터: 결제 검증 통합",
      status: "completed",
      version: 2,
      endedAt: at(4),
      result: successfulSwarmResult(integration) as never,
      tags: [masterSwarmBotTag(botId)],
    });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);

    await expect.element(screen.getByText(/integration merged/)).toBeVisible();
    await user.click(screen.getByText("결제 검증 통합"));
    await expect
      .element(screen.getByRole("heading", { name: "Everything is on one branch" }))
      .toBeVisible();
    const normalized = (screen.container.textContent ?? "").replace(/\s+/g, " ");
    expect(normalized).toContain(branch);
    expect(normalized).toContain(commit);
    expect(normalized).toContain("2 integrated paths");
    expect(normalized).toContain("then merge or push it yourself when ready");
    expect(normalized).not.toContain('"integration"');

    await user.click(screen.getByRole("button", { name: "Copy integration branch" }));
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(branch));
    await user.click(screen.getByRole("button", { name: "Copy integration commit" }));
    await vi.waitFor(() => expect(write).toHaveBeenCalledWith(commit));
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth + 1);
  });

  it.each([
    {
      status: "unchanged",
      integration: { status: "unchanged", branch: null, commit: null, paths: [], reason: null },
      listText: "integration unchanged",
      title: "Nothing had to change",
      statusText: "No worker changes differed from the approved base",
      guidance: "inspect the job evidence before starting another swarm",
    },
    {
      status: "blocked",
      integration: {
        status: "blocked",
        branch: null,
        commit: null,
        paths: [],
        reason: 'integration did not start because job "web-화면" ended as failed: worker stopped',
      },
      listText: "integration blocked",
      title: "Nothing was merged",
      statusText: "Integration did not run, so no integration commit was created.",
      guidance: "integrate manually or start a new swarm",
    },
  ] as const)(
    "renders a v2 $status integration outcome as structured guidance",
    async ({ status, integration, listText, title, statusText, guidance }) => {
      reset();
      const run = makeRun(`run-integration-${status}`, {
        title: `Master swarm for 마스터: ${status} 통합`,
        status: "completed",
        version: 2,
        endedAt: at(4),
        result: successfulSwarmResult(integration) as never,
        tags: [masterSwarmBotTag(botId)],
      });
      state.snapshot = { workflows: [], runs: [run], questions: [] };
      state.details = {
        [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
      };

      await using screen = await mountPanel({ width: 390 });
      const user = userEvent.setup();

      await expect.element(screen.getByText(new RegExp(listText))).toBeVisible();
      await user.click(screen.getByText(`${status} 통합`));
      await expect.element(screen.getByRole("heading", { name: title })).toBeVisible();
      const normalized = (screen.container.textContent ?? "").replace(/\s+/g, " ");
      expect(normalized).toContain(statusText);
      expect(normalized).toContain(guidance);
      if (integration.reason !== null) expect(normalized).toContain(integration.reason);
      expect(normalized).not.toContain('"integration"');
      expect(normalized).not.toContain(JSON.stringify(integration));
    },
  );

  it("keeps the legacy v1 integration note out of the structured finished-run ui", async () => {
    reset();
    const legacyNote = "not started: review each worktree and resolve conflicts manually";
    const run = makeRun("run-integration-legacy-v1", {
      title: "Master swarm for 마스터: 레거시 수동 통합",
      status: "completed",
      version: 1,
      endedAt: at(4),
      result: successfulSwarmResult(legacyNote) as never,
      tags: [masterSwarmBotTag(botId)],
    });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();

    await expect.element(screen.getByText(/3 of 3 jobs done/)).toBeVisible();
    await user.click(screen.getByText("레거시 수동 통합"));
    await expect.element(screen.getByRole("heading", { name: "레거시 수동 통합" })).toBeVisible();
    expect(screen.getByText(/Next step/).query()).toBeNull();
    expect(screen.container.textContent).not.toContain(legacyNote);
    expect(screen.container.textContent).not.toContain("integration merged");
  });

  it("shows the canonical plan approval once, structured, and sends exact choice values", async () => {
    reset();
    const run = makeRun("run-approval", {
      title: "Master swarm for 마스터: 결제 모듈 리팩터링",
      status: "waiting",
      tags: [masterSwarmBotTag(botId)],
    });
    const question = approvalQuestion(run.runId);
    state.snapshot = { workflows: [], runs: [run], questions: [question] };
    state.details = {
      [run.runId]: {
        run,
        steps: [
          makeStep("plan", {
            kind: "agent",
            threadId: "thread-plan",
            result: planResult as never,
          }),
          makeStep("validate-plan"),
          makeStep("approve-plan", { kind: "ask", status: "running", endedAt: null }),
        ],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();

    await user.click(screen.getByText("결제 모듈 리팩터링"));

    await expect.element(screen.getByRole("heading", { name: "Plan approval" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("Approve 3 master-swarm jobs?");
    expect(screen.container.textContent).toContain(
      "결제 모듈 리팩터링을 진행하려고 해. 입력 검증이 여러 곳에 흩어져 있어서 한 곳으로 모으고 싶고",
    );
    expect(screen.container.textContent).toContain("project-test");
    expect(screen.container.textContent).toContain("origin/main");
    expect(screen.container.textContent).toContain("devin / swe-2-1-max");
    expect(screen.container.textContent).toContain("reasoning: high");
    expect(screen.container.textContent).toContain("Workers start in separate worktrees");
    expect(screen.container.textContent).toContain("not merged automatically");
    expect(screen.container.textContent).not.toContain("creates one new local integration branch");
    await expect.element(screen.getByText("Wave 1")).toBeVisible();
    await expect.element(screen.getByText("Wave 2")).toBeVisible();
    await expect.element(screen.getByText("Wave 3")).toBeVisible();
    await expect.element(screen.getByText(/after api-정리/)).toBeVisible();
    await expect.element(screen.getByText(/after web-화면/)).toBeVisible();
    expect(screen.container.textContent).toContain("apps/server/src/payments");
    expect(screen.container.textContent).toContain("apps/web/src/payments");
    expect(screen.container.textContent).toContain("apps/server/src/settlement");
    expect(screen.container.textContent).toContain("결제 API 회귀 테스트가 통과한다");
    expect(screen.container.textContent).toContain("390px와 900px 화면에서 가로 스크롤이 없다");
    expect(screen.container.textContent).toContain("배치 단위 테스트가 통과한다");

    const firstInstruction =
      "결제 API 엔드포인트의 입력 검증을 한 곳으로 모으고, 기존 동작이 깨지지 않는 회귀 테스트를 먼저 추가한다";
    const occurrences = (needle: string) =>
      (screen.container.textContent ?? "").split(needle).length - 1;
    expect(occurrences(firstInstruction)).toBe(1);
    expect(occurrences("Workers start in separate worktrees")).toBe(1);
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth + 1);

    const approve = screen.getByRole("button", { name: /^Approve$/ });
    const reject = screen.getByRole("button", { name: /^Reject$/ });
    expect(approve.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
    expect(reject.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

    await user.click(approve);
    await expect.poll(() => state.commands.length, { timeout: 3000 }).toBe(1);
    expect(state.commands[0]).toEqual({
      runId: run.runId,
      name: "approve-plan",
      choice: "approve",
    });

    await user.click(reject);
    await expect.poll(() => state.commands.length, { timeout: 3000 }).toBe(2);
    expect(state.commands[1]).toEqual({
      runId: run.runId,
      name: "approve-plan",
      choice: "reject",
    });
  });

  it("shows the v2 auto-integration disclosure before the approve action", async () => {
    reset();
    const run = makeRun("run-approval-v2", {
      title: "Master swarm for 마스터: 결제 모듈 리팩터링",
      status: "waiting",
      version: 2,
      tags: [masterSwarmBotTag(botId)],
    });
    const question = approvalQuestion(run.runId, {}, 2);
    state.snapshot = { workflows: [], runs: [run], questions: [question] };
    state.details = {
      [run.runId]: {
        run,
        steps: [makeStep("approve-plan", { kind: "ask", status: "running", endedAt: null })],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    await user.click(screen.getByText("결제 모듈 리팩터링"));

    await expect.element(screen.getByRole("heading", { name: "Plan approval" })).toBeVisible();
    const disclosure = screen.getByText(/one new local integration branch/);
    await expect.element(disclosure).toBeVisible();
    const normalized = (screen.container.textContent ?? "").replace(/\s+/g, " ");
    expect(normalized).toContain(
      "Approving this plan creates one new local integration branch after all workers succeed.",
    );
    expect(normalized).toContain(
      "The server never changes the source checkout, base branch, index, or worker worktrees, and never pushes.",
    );
    expect(normalized).toContain("Conflicts are kept for manual review.");
    expect(normalized).not.toContain("Their work is not merged automatically.");

    const approve = screen.getByRole("button", { name: /^Approve$/ });
    expect(
      disclosure.element().compareDocumentPosition(approve.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("preserves the full markdown preview when the plan payload is incomplete", async () => {
    reset();
    const run = makeRun("run-plan-fallback", {
      status: "waiting",
      tags: [masterSwarmBotTag(botId)],
    });
    const question = approvalQuestion(run.runId, { waves: [] });
    state.snapshot = { workflows: [], runs: [run], questions: [question] };
    state.details = {
      [run.runId]: {
        run,
        steps: [makeStep("approve-plan", { kind: "ask", status: "running", endedAt: null })],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    await user.click(screen.getByText(/work run-plan-fallback/));

    await expect.element(screen.getByRole("heading", { name: "Plan approval" })).toBeVisible();
    expect(screen.container.textContent).toContain("## Master swarm plan");
    expect(screen.container.textContent).toContain("### Wave 1");
    expect(screen.container.textContent).toContain("Workers start in separate worktrees");
  });

  it("drills into a run on narrow widths and backs out to the list", async () => {
    reset();
    const run = makeRun("run-drill", { tags: [masterSwarmBotTag(botId)] });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: {
        run,
        steps: [
          makeStep("plan", { kind: "agent", result: planResult as never }),
          makeStep("dispatch"),
          makeStep(`dispatch/job/${encodeURIComponent("api-정리")}`, {
            kind: "agent",
            status: "running",
            endedAt: null,
          }),
        ],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();

    await expect.element(screen.getByText(/work run-drill/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /Back to runs/ }))
      .not.toBeInTheDocument();

    await user.click(screen.getByText(/work run-drill/));
    const back = screen.getByRole("button", { name: /Back to runs/ });
    await expect.element(back).toBeVisible();
    // The detail replaces the list while drilled: real job rows with real counts.
    await vi.waitFor(() => expect(jobRow(screen, "api-정리")).toBeVisible());
    expect(screen.container.textContent).toContain("1 running");

    await user.click(back);
    await expect.element(screen.getByText(/work run-drill/)).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /Back to runs/ }))
      .not.toBeInTheDocument();
  });

  it("lays list and detail side by side on wide widths without a drill", async () => {
    reset();
    const run = makeRun("run-wide", { tags: [masterSwarmBotTag(botId)] });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: {
        run,
        steps: [makeStep("plan", { kind: "agent", result: planResult as never })],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({ width: 900 });
    // No drill needed: the first run shows beside the list, and no back button exists.
    await expect.element(screen.getByRole("heading", { name: /work run-wide/ })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: /Back to runs/ }))
      .not.toBeInTheDocument();
  });

  it("stops an active run through the confirm dialog", async () => {
    reset();
    const run = makeRun("run-stop", { status: "running", tags: [masterSwarmBotTag(botId)] });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    await user.click(screen.getByText(/work run-stop/));
    await user.click(screen.getByRole("button", { name: /Stop/ }));

    await expect.poll(() => state.commands.length, { timeout: 3000 }).toBe(1);
    expect(state.commands[0]).toEqual({ runId: run.runId });
  });

  it("never stops when the confirm dialog is declined", async () => {
    reset();
    state.confirmResult = false;
    const run = makeRun("run-keep", { status: "running", tags: [masterSwarmBotTag(botId)] });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    await user.click(screen.getByText(/work run-keep/));
    await user.click(screen.getByRole("button", { name: /Stop/ }));
    // The milestone is the dialog itself: once it answered "no", the decline path is
    // microtasks only, and flushing them inside act leaves nothing else able to cancel.
    await expect.poll(() => state.confirmCalls, { timeout: 3000 }).toBe(1);
    await act(async () => {});
    expect(state.commands.length).toBe(0);
  });

  it("resumes a paused run", async () => {
    reset();
    const run = makeRun("run-paused", {
      status: "paused",
      tags: [masterSwarmBotTag(botId)],
    });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    await user.click(screen.getByText(/work run-paused/));
    await user.click(screen.getByRole("button", { name: /Resume/ }));
    await expect.poll(() => state.commands.length, { timeout: 3000 }).toBe(1);
    expect(state.commands[0]).toEqual({ runId: run.runId });
  });

  it("opens job evidence in the step's thread", async () => {
    reset();
    const run = makeRun("run-evidence", { tags: [masterSwarmBotTag(botId)] });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: {
        run,
        steps: [
          makeStep("plan", { kind: "agent", result: planResult as never }),
          makeStep(`dispatch/job/${encodeURIComponent("api-정리")}`, {
            kind: "agent",
            status: "completed",
            threadId: "thread-job-api",
          }),
        ],
        references: [],
        questions: [],
        children: [],
      },
    };

    const screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    await user.click(screen.getByText(/work run-evidence/));
    await openJob(screen, "api-정리");
    const evidence = screen.getByRole("button", { name: /Evidence/ });
    await expect.element(evidence).toBeVisible();
    await user.click(evidence);
    await expect
      .poll(
        () =>
          (screen as Screen & { router: { state: { location: { pathname: string } } } }).router
            .state.location.pathname,
        { timeout: 3000 },
      )
      .toBe(`/threads/${environmentId}/thread-job-api`);
    await screen[Symbol.asyncDispose]();
  });

  it("allows starting a swarm when the model routes through a pool", async () => {
    reset();
    const poolId = ProviderPoolId.make("pool-team");
    state.settingsAtom = makeSettingsAtom({
      providerPools: {
        [poolId]: {
          driver: driverKind,
          displayName: "Team Codex Pool",
          memberInstanceIds: [instanceId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
      },
    });
    const pooled: Bot["modelSelection"] = {
      instanceId,
      model: "gpt-5.4",
      poolId,
    };
    await using screen = await mountPanel({ width: 390, bot: makeBot(pooled) });
    const user = userEvent.setup();

    await expect.element(screen.getByText(/Team Codex Pool · GPT-5\.4/)).toBeVisible();
    expect(screen.container.textContent).not.toContain("needs a model selection");

    await user.type(screen.getByLabelText("Swarm request"), "풀 계정으로 스웜을 시작해줘");
    await user.type(screen.getByLabelText("Base ref"), "origin/main");
    const startButton = screen.getByRole("button", { name: /Start swarm/ });
    expect(startButton).not.toBeDisabled();
    await user.click(startButton);

    await expect.poll(() => state.commands.length, { timeout: 3000 }).toBe(1);
    expect(state.commands[0]).toMatchObject({
      botId,
      request: "풀 계정으로 스웜을 시작해줘",
      baseRef: "origin/main",
    });
  });

  it("allows starting a swarm when the model routes through a failover chain and falls back to ids when settings are absent", async () => {
    reset();
    const chainId = ProviderFailoverChainId.make("chain-primary");
    const poolId = ProviderPoolId.make("pool-team");
    state.settingsAtom = makeSettingsAtom({
      providerPools: {
        [poolId]: {
          driver: driverKind,
          displayName: "Team Codex Pool",
          memberInstanceIds: [instanceId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
      },
      providerFailoverChains: {
        [chainId]: {
          displayName: "Primary Failover",
          hops: [{ poolId }],
          enabled: true,
          returnToPreferred: false,
        },
      },
    });
    const chained: Bot["modelSelection"] = {
      instanceId,
      model: "gpt-5.4",
      poolId,
      chainId,
      chainHopIndex: 0,
    };
    {
      await using screen = await mountPanel({ width: 390, bot: makeBot(chained) });
      const user = userEvent.setup();

      await expect
        .element(screen.getByText(/Primary Failover · Team Codex Pool · GPT-5\.4/))
        .toBeVisible();
      await user.type(screen.getByLabelText("Swarm request"), "체인으로 스웜을 시작해줘");
      await user.type(screen.getByLabelText("Base ref"), "origin/main");
      const startButton = screen.getByRole("button", { name: /Start swarm/ });
      expect(startButton).not.toBeDisabled();
      await user.click(startButton);

      await expect.poll(() => state.commands.length, { timeout: 3000 }).toBe(1);
      expect(state.commands[0]).toMatchObject({
        botId,
        request: "체인으로 스웜을 시작해줘",
        baseRef: "origin/main",
      });
    }

    reset();
    const fallbackChain: Bot["modelSelection"] = {
      instanceId,
      model: "gpt-5.4",
      chainId: ProviderFailoverChainId.make("chain-unconfigured"),
      chainHopIndex: 0,
    };
    await using fallbackScreen = await mountPanel({ width: 390, bot: makeBot(fallbackChain) });
    await expect.element(fallbackScreen.getByText(/chain-unconfigured · GPT-5\.4/)).toBeVisible();
  });

  it("blocks the composer when the bot has no model selection", async () => {
    reset();
    await using screen = await mountPanel({ width: 390, bot: makeBot(null) });
    const user = userEvent.setup();

    await expect
      .element(
        screen.getByText(
          /The master bot needs a model selection\. Pick a model, account pool, or fallback chain for this bot first\./,
        ),
      )
      .toBeVisible();
    await user.type(screen.getByLabelText("Swarm request"), "작업 요청");
    await user.type(screen.getByLabelText("Base ref"), "origin/main");
    expect(screen.getByRole("button", { name: /Start swarm/ })).toBeDisabled();
  });

  it("displays pool and failover chain routing details in the plan approval card", async () => {
    reset();
    const poolId = ProviderPoolId.make("pool-team");
    const chainId = ProviderFailoverChainId.make("chain-primary");
    state.settingsAtom = makeSettingsAtom({
      providerPools: {
        [poolId]: {
          driver: driverKind,
          displayName: "Team Codex Pool",
          memberInstanceIds: [instanceId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
      },
      providerFailoverChains: {
        [chainId]: {
          displayName: "Primary Failover",
          hops: [{ poolId }],
          enabled: true,
          returnToPreferred: false,
        },
      },
    });
    const run = makeRun("run-approval-routed", {
      title: "Master swarm for 마스터: 다계정 풀 승인 확인",
      status: "waiting",
      version: 2,
      tags: [masterSwarmBotTag(botId)],
    });
    const question = approvalQuestion(
      run.runId,
      {
        model: {
          instanceId: "codex",
          model: "gpt-5.4",
          poolId: "pool-team",
          chainId: "chain-primary",
          chainHopIndex: 0,
          options: [{ id: "reasoning", value: "high" }],
        },
        reviewModel: {
          instanceId: "claude",
          model: "claude-sonnet-4",
          poolId: "pool-review-fallback",
        },
      },
      2,
    );
    state.snapshot = { workflows: [], runs: [run], questions: [question] };
    state.details = {
      [run.runId]: {
        run,
        steps: [makeStep("approve-plan", { kind: "ask", status: "running", endedAt: null })],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    await user.click(screen.getByText("다계정 풀 승인 확인"));

    await expect.element(screen.getByRole("heading", { name: "Plan approval" })).toBeVisible();
    const normalized = (screen.container.textContent ?? "").replace(/\s+/g, " ");
    expect(normalized).toContain("Fallback chain: Primary Failover");
    expect(normalized).toContain("Pool: Team Codex Pool");
    expect(normalized).toContain("codex / gpt-5.4");
    expect(normalized).toContain("Review model");
    expect(normalized).toContain("Pool: pool-review-fallback");
    expect(normalized).toContain("claude / claude-sonnet-4");
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth + 1);
  });

  it("displays heterogeneous per-job worker routes and pool names in the plan approval card", async () => {
    reset();
    const claudeDriver = ProviderDriverKind.make("claudeAgent");
    const claudeInstanceId = ProviderInstanceId.make("claude");
    const claudePoolId = ProviderPoolId.make("claude-opus-pool");
    const codexPoolId = ProviderPoolId.make("codex-pool");
    state.settingsAtom = makeSettingsAtom({
      providerPools: {
        [claudePoolId]: {
          driver: claudeDriver,
          displayName: "Claude Opus Pool",
          memberInstanceIds: [claudeInstanceId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
        [codexPoolId]: {
          driver: driverKind,
          displayName: "Team Codex Pool",
          memberInstanceIds: [instanceId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
      },
    });
    const run = makeRun("run-approval-heterogeneous-routes", {
      title: "Master swarm for 마스터: 이기종 풀 역할 라우팅 승인",
      status: "waiting",
      version: 2,
      tags: [masterSwarmBotTag(botId)],
    });
    const question = approvalQuestion(
      run.runId,
      {
        workerRoutes: [
          {
            id: "deep-arch",
            label: "Deep architecture",
            description: "Complex refactoring and design",
            model: {
              instanceId: "claude",
              model: "claude-opus-4-6",
              poolId: "claude-opus-pool",
            },
          },
          {
            id: "backend",
            label: "Backend coding",
            description: "Server and API implementation",
            model: {
              instanceId: "codex",
              model: "gpt-5.4",
              poolId: "codex-pool",
            },
          },
        ],
        jobs: [
          {
            ...planResult.jobs[0]!,
            route: "deep-arch",
            model: {
              instanceId: "claude",
              model: "claude-opus-4-6",
              poolId: "claude-opus-pool",
            },
          },
          {
            ...planResult.jobs[1]!,
            route: "backend",
            model: {
              instanceId: "codex",
              model: "gpt-5.4",
              poolId: "codex-pool",
            },
          },
          planResult.jobs[2]!,
        ],
      },
      2,
    );
    state.snapshot = { workflows: [], runs: [run], questions: [question] };
    state.details = {
      [run.runId]: {
        run,
        steps: [makeStep("approve-plan", { kind: "ask", status: "running", endedAt: null })],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({ width: 390 });
    const user = userEvent.setup();
    await user.click(screen.getByText("이기종 풀 역할 라우팅 승인"));

    await expect.element(screen.getByRole("heading", { name: "Plan approval" })).toBeVisible();
    const normalized = (screen.container.textContent ?? "").replace(/\s+/g, " ");
    expect(normalized).toContain("Worker routes");
    expect(normalized).toContain("Deep architecture");
    expect(normalized).toContain("Claude Opus Pool · Claude Opus 4.6");
    expect(normalized).toContain("Backend coding");
    expect(normalized).toContain("Team Codex Pool · GPT-5.4");

    const jobCards = [...screen.container.querySelectorAll("ol ol > li")];
    const apiCard = jobCards.find((card) => card.textContent?.includes("api-정리"));
    const webCard = jobCards.find((card) => card.textContent?.includes("web-화면"));
    const batchCard = jobCards.find((card) => card.textContent?.includes("정산-배치"));
    expect(apiCard?.textContent).toContain("Deep architecture");
    expect(apiCard?.textContent).toContain("Claude Opus Pool · Claude Opus 4.6");
    expect(apiCard?.textContent).not.toContain("Team Codex Pool");
    expect(webCard?.textContent).toContain("Backend coding");
    expect(webCard?.textContent).toContain("Team Codex Pool · GPT-5.4");
    expect(webCard?.textContent).not.toContain("Claude Opus Pool");
    expect(batchCard?.textContent).not.toContain("Deep architecture");
    expect(batchCard?.textContent).not.toContain("Backend coding");
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth + 1);
  });

  it("shows worker account badges and multi-account distribution summary from thread shells", async () => {
    reset();
    const workInstanceId = ProviderInstanceId.make("codex_work");
    const poolId = ProviderPoolId.make("pool-team");
    state.settingsAtom = makeSettingsAtom({
      providerInstances: {
        [instanceId]: {
          driver: driverKind,
          displayName: "Codex Primary",
          accentColor: "#2563eb",
        },
        [workInstanceId]: {
          driver: driverKind,
          displayName: "Codex Work",
          accentColor: "#059669",
        },
      },
      providerPools: {
        [poolId]: {
          driver: driverKind,
          displayName: "Team Codex Pool",
          memberInstanceIds: [instanceId, workInstanceId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: false,
          enabled: true,
        },
      },
    });
    setThreadShell(
      makeThreadFixture({
        environmentId,
        id: ThreadId.make("thread-job-api"),
        providerInstanceId: instanceId,
        modelSelection: {
          instanceId,
          model: "gpt-5.4",
          poolId,
        },
      }),
    );
    setThreadShell(
      makeThreadFixture({
        environmentId,
        id: ThreadId.make("thread-job-web"),
        providerInstanceId: workInstanceId,
        modelSelection: {
          instanceId,
          model: "gpt-5.4",
          poolId,
        },
      }),
    );
    const run = makeRun("run-multi-account", {
      title: "Master swarm for 마스터: 다계정 병렬 분산",
      status: "running",
      tags: [masterSwarmBotTag(botId)],
    });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: {
        run,
        steps: [
          makeStep("plan", { kind: "agent", result: planResult as never }),
          makeStep(`dispatch/job/${encodeURIComponent("api-정리")}`, {
            kind: "agent",
            status: "running",
            endedAt: null,
            threadId: "thread-job-api",
          }),
          makeStep(`dispatch/job/${encodeURIComponent("web-화면")}`, {
            kind: "agent",
            status: "running",
            endedAt: null,
            threadId: "thread-job-web",
          }),
        ],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({
      width: 390,
      bot: makeBot({ instanceId, model: "gpt-5.4", poolId }),
    });
    const user = userEvent.setup();
    await user.click(screen.getByText("다계정 병렬 분산"));

    await expect.element(screen.getByText(/across 2 accounts/)).toBeVisible();

    await openJob(screen, "api-정리");
    await openJob(screen, "web-화면");
    await vi.waitFor(() => {
      expect(jobRow(screen, "api-정리").textContent).toContain("Codex Primary");
      expect(jobRow(screen, "web-화면").textContent).toContain("Codex Work");
    });
    expect(jobRow(screen, "api-정리").textContent).not.toContain("Pool routed");
    expect(jobRow(screen, "api-정리").textContent).not.toContain("Hop #");
    expect(jobRow(screen, "web-화면").textContent).toContain("Pool routed");
    expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth + 1);
  });

  it("shows a chain failover hop badge when a worker thread hopped to another chain tier", async () => {
    reset();
    const claudeDriver = ProviderDriverKind.make("claudeAgent");
    const claudeBackupId = ProviderInstanceId.make("claude_backup");
    const chainId = ProviderFailoverChainId.make("chain-primary");
    const poolId = ProviderPoolId.make("pool-claude");
    state.settingsAtom = makeSettingsAtom({
      providerInstances: {
        [instanceId]: {
          driver: driverKind,
          displayName: "Codex Primary",
        },
        [claudeBackupId]: {
          driver: claudeDriver,
          displayName: "Claude Backup",
          accentColor: "#d97757",
        },
      },
      providerPools: {
        [poolId]: {
          driver: claudeDriver,
          displayName: "Claude Backup Pool",
          memberInstanceIds: [claudeBackupId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
      },
    });
    setThreadShell(
      makeThreadFixture({
        environmentId,
        id: ThreadId.make("thread-job-primary"),
        providerInstanceId: instanceId,
        modelSelection: {
          instanceId,
          model: "gpt-5.4",
          chainId,
          chainHopIndex: 0,
        },
      }),
    );
    setThreadShell(
      makeThreadFixture({
        environmentId,
        id: ThreadId.make("thread-job-hopped"),
        providerInstanceId: claudeBackupId,
        modelSelection: {
          instanceId: claudeBackupId,
          model: "claude-sonnet-4",
          poolId,
          chainId,
          chainHopIndex: 1,
        },
      }),
    );
    const run = makeRun("run-chain-hop", {
      title: "Master swarm for 마스터: 체인 페일오버 확인",
      status: "running",
      tags: [masterSwarmBotTag(botId)],
    });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: {
        run,
        steps: [
          makeStep("plan", { kind: "agent", result: planResult as never }),
          makeStep(`dispatch/job/${encodeURIComponent("api-정리")}`, {
            kind: "agent",
            status: "completed",
            threadId: "thread-job-primary",
          }),
          makeStep(`dispatch/job/${encodeURIComponent("web-화면")}`, {
            kind: "agent",
            status: "running",
            endedAt: null,
            threadId: "thread-job-hopped",
          }),
        ],
        references: [],
        questions: [],
        children: [],
      },
    };

    await using screen = await mountPanel({
      width: 390,
      bot: makeBot({ instanceId, model: "gpt-5.4", chainId, chainHopIndex: 0 }),
    });
    const user = userEvent.setup();
    await user.click(screen.getByText("체인 페일오버 확인"));

    await openJob(screen, "api-정리");
    await openJob(screen, "web-화면");
    await vi.waitFor(() => {
      expect(jobRow(screen, "api-정리").textContent).toContain("Codex Primary");
      expect(jobRow(screen, "web-화면").textContent).toContain("Claude Backup");
    });
    expect(jobRow(screen, "api-정리").textContent).not.toContain("Hop #");
    expect(jobRow(screen, "web-화면").textContent).toContain("Hop #2");
    expect(jobRow(screen, "web-화면").textContent).toContain("Pool routed");
    await expect.element(screen.getByText(/across 2 accounts/)).toBeVisible();
  });

  it("keeps an unfinished goal while another run is read", async () => {
    reset();
    const run = makeRun("run-beside", { tags: [masterSwarmBotTag(botId)] });
    state.snapshot = { workflows: [], runs: [run], questions: [] };
    state.details = {
      [run.runId]: { run, steps: [], references: [], questions: [], children: [] },
    };
    await using screen = await mountPanel({ width: 900 });
    const user = userEvent.setup();
    const start = screen.getByRole("button", { name: /^New swarm/ });

    await user.click(start);
    await user.type(screen.getByLabelText("Swarm request"), "결제 화면을 나눠서 만들어줘");
    await user.click(screen.getByRole("button", { name: /work run-beside/ }));
    await expect.element(screen.getByRole("heading", { name: /work run-beside/ })).toBeVisible();
    expect(start.element().textContent).toContain("결제 화면을 나눠서 만들어줘");

    await user.click(start);
    await expect
      .element(screen.getByLabelText("Swarm request"))
      .toHaveValue("결제 화면을 나눠서 만들어줘");
  });

  it("opens on the start page when the bot has no runs yet", async () => {
    reset();
    await using screen = await mountPanel({ width: 900 });
    await expect.element(screen.getByText(/No swarm runs yet/)).toBeVisible();
    await expect.element(screen.getByLabelText("Swarm request")).toBeVisible();
  });
});
