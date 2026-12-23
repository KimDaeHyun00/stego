import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ProviderAuthState,
  type ProviderInstallState,
  type ServerProvider,
  type UnifiedSettings,
} from "@stego-dev/contracts";
import * as Duration from "effect/Duration";
import { AsyncResult, type Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  threads: null as unknown as Atom.Writable<ReadonlyArray<OrchestrationV2ThreadShell>>,
  authByInstance: new Map<string, ProviderAuthState>(),
  installationByInstance: new Map<string, ProviderInstallState>(),
  settings: null as unknown as UnifiedSettings,
  canWriteSettings: true,
  refresh: vi.fn(),
  startAuth: vi.fn(),
  respondAuth: vi.fn(),
  completeAuth: vi.fn(),
  cancelAuth: vi.fn(),
  logoutAuth: vi.fn(),
  setModelSelection: vi.fn(),
  updateSettings: vi.fn(),
  mutateProviderInstance: vi.fn(),
  mutateProviderPool: vi.fn(),
  confirm: vi.fn<() => Promise<boolean>>(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.providers = providers;
  const commandLabels = {
    refreshProviders: "refresh",
    startProviderAuth: "start-auth",
    respondProviderAuth: "respond-auth",
    completeProviderAuth: "complete-auth",
    cancelProviderAuth: "cancel-auth",
    logoutProviderAuth: "logout-auth",
  } as const;
  const labelled = Object.fromEntries(
    Object.entries(commandLabels).map(([key, label]) => [
      key,
      { ...actual.serverEnvironment[key as keyof typeof commandLabels], label },
    ]),
  );
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      ...labelled,
      providerAuthState: ((target: { input: { instanceId: string } }) => ({
        kind: "auth",
        instanceId: target.input.instanceId,
      })) as never,
      providerInstallState: ((target: { input: { instanceId: string } }) => ({
        kind: "install",
        instanceId: target.input.instanceId,
      })) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { label?: string }) =>
    ({
      refresh: state.refresh,
      "start-auth": state.startAuth,
      "respond-auth": state.respondAuth,
      "complete-auth": state.completeAuth,
      "cancel-auth": state.cancelAuth,
      "logout-auth": state.logoutAuth,
    })[command.label ?? ""] ?? vi.fn()) as never,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((query: { kind?: string; instanceId?: string } | null) => ({
    data:
      query?.kind === "auth" && query.instanceId
        ? (state.authByInstance.get(query.instanceId) ?? {
            instanceId: ProviderInstanceId.make(query.instanceId),
            phase: "idle",
            flowId: null,
            authorizationUrl: null,
            expiresAt: null,
            message: null,
          })
        : query?.kind === "install" && query.instanceId
          ? (state.installationByInstance.get(query.instanceId) ?? null)
          : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));

vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const threads = Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]).pipe(Atom.keepAlive);
  state.threads = threads;
  return {
    ...actual,
    environmentThreadShells: {
      ...actual.environmentThreadShells,
      environmentThreadsAtom: (() => threads) as never,
    } as never,
    threadEnvironment: {
      ...actual.threadEnvironment,
      setModelSelection: { label: "set-model-selection" } as never,
    } as never,
  };
});

vi.mock(import("../../state/use-orchestration-command"), async (original) => ({
  ...(await original()),
  useOrchestrationCommand: ((command: { label?: string }) =>
    command?.label === "set-model-selection" ? state.setModelSelection : vi.fn()) as never,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => state.settings) as never,
  useUpdateEnvironmentSettings: (() => state.updateSettings) as never,
  usePersistEnvironmentProviderInstanceMutation: (() => state.mutateProviderInstance) as never,
  usePersistEnvironmentProviderPoolMutation: (() => state.mutateProviderPool) as never,
}));

vi.mock(import("../../state/session"), async (original) => {
  const scope = (_environmentId: string, requested: string) =>
    requested === "settings:write" ? state.canWriteSettings : true;
  return {
    ...(await original()),
    useEnvironmentScope: scope as never,
    readEnvironmentScope: scope as never,
  };
});

vi.mock(import("~/localApi"), async (original) => {
  const api = {
    dialogs: { confirm: state.confirm },
    shell: { openExternal: vi.fn() },
  };
  return {
    ...(await original()),
    readLocalApi: (() => api) as never,
    ensureLocalApi: (() => api) as never,
  };
});

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { EnvironmentProviderAccounts } from "./ProviderAccountsPanel";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";

const environmentId = EnvironmentId.make("local-dev");
const claudeDefaultId = ProviderInstanceId.make("claudeAgent");
const claudeWorkId = ProviderInstanceId.make("claudeAgent_work");
const claudePersonalId = ProviderInstanceId.make("claudeAgent_personal");
const codexDefaultId = ProviderInstanceId.make("codex");
const antigravityDefaultId = ProviderInstanceId.make("antigravity");

function makeProvider(
  overrides: Partial<ServerProvider> & {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
  },
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-22T00:00:00.000Z",
    models: [
      {
        slug: "primary-model",
        name: "Primary Model",
        isCustom: false,
        isDefault: true,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

const setProviders = (providers: ReadonlyArray<ServerProvider>) =>
  act(async () => appAtomRegistry.set(state.providers, providers));

const setThreads = (threads: ReadonlyArray<Partial<OrchestrationV2ThreadShell>>) =>
  act(async () =>
    appAtomRegistry.set(state.threads, threads as ReadonlyArray<OrchestrationV2ThreadShell>),
  );

function panel() {
  return (
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/accounts p-4">
        <EnvironmentProviderAccounts
          environmentId={environmentId}
          environmentLabel="Workstation"
          platformOs="windows"
        />
      </div>
    </RegistryContext.Provider>
  );
}

async function setup() {
  await page.viewport(1280, 900);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.canWriteSettings = true;
  state.authByInstance.clear();
  state.installationByInstance.clear();
  state.updateSettings.mockReset();
  state.mutateProviderInstance.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.mutateProviderPool.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.setModelSelection.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.refresh.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.startAuth.mockReset().mockResolvedValue(AsyncResult.success({ flowId: "flow-1" }));
  state.respondAuth.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.completeAuth.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.cancelAuth.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.logoutAuth.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.confirm.mockReset().mockResolvedValue(false);
  await setThreads([]);
  await setProviders([
    makeProvider({
      instanceId: claudeDefaultId,
      driver: ProviderDriverKind.make("claudeAgent"),
      auth: { status: "authenticated", email: "host@claude.ai", label: "Claude Max" },
      usageLimits: {
        checkedAt: "2026-12-22T00:00:00.000Z",
        windows: [
          { id: "five_hour", kind: "session", label: "5-hour window", usedPercent: 18 },
          { id: "seven_day", kind: "weekly", label: "7-day window", usedPercent: 35 },
        ],
      },
    }),
    makeProvider({
      instanceId: codexDefaultId,
      driver: ProviderDriverKind.make("codex"),
      auth: { status: "authenticated", email: "dev@openai.com", label: "ChatGPT" },
    }),
    makeProvider({
      instanceId: antigravityDefaultId,
      driver: ProviderDriverKind.make("antigravity"),
      enabled: false,
      auth: { status: "unauthenticated" },
      setup: { canAuthenticate: true, canInstall: true },
    }),
  ]);
}

describe("ProviderAccountsPanel", () => {
  it("renders Claude, Codex, and Antigravity sections with System default details and usage badges", async () => {
    await setup();
    await using _screen = await render(panel(), { router: "/settings/accounts" });

    await expect.element(page.getByRole("heading", { name: "Claude" })).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Codex" })).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "Antigravity" })).toBeVisible();
    await expect.element(page.getByText("In use", { exact: true })).toHaveLength(2);
    await expect.element(page.getByText("host@claude.ai")).not.toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Toggle account email visibility" }).first(),
    );
    await expect.element(page.getByText("host@claude.ai")).toBeVisible();
    await expect.element(page.getByText("82% left")).toBeVisible();
    await expect.element(page.getByText("65% left")).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Manage account pools" })).toBeVisible();
  });

  it("filters managed accounts via the search bar and supports inline rename on Enter and cancel on Escape", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [claudeWorkId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Work Claude",
          enabled: true,
          config: { enabled: true, profileMode: "isolated" },
        },
        [claudePersonalId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Personal Claude",
          enabled: true,
          config: { enabled: true, profileMode: "isolated" },
        },
        ...Object.fromEntries(
          // Search only appears once there are enough accounts to look through.
          ["one", "two", "three"].map((name) => [
            `claudeAgent_${name}`,
            {
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: `Spare ${name}`,
              enabled: true,
              config: { enabled: true, profileMode: "isolated" },
            },
          ]),
        ),
      },
    };
    await setProviders([
      makeProvider({
        instanceId: claudeDefaultId,
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated", email: "host@claude.ai" },
      }),
      makeProvider({
        instanceId: claudeWorkId,
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated", email: "work@acme.io" },
      }),
      makeProvider({
        instanceId: claudePersonalId,
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated", email: "me@home.dev" },
      }),
    ]);

    await using _screen = await render(panel(), { router: "/settings/accounts" });

    const search = page.getByRole("textbox", { name: "Search Claude accounts" });
    await search.fill("work@acme.io");
    await expect.element(page.getByText("Work Claude")).toBeVisible();
    await expect.element(page.getByText("Personal Claude")).not.toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    await expect.element(page.getByText("Personal Claude")).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "More for Work Claude" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Rename" }));
    const renameInput = page.getByRole("textbox", { name: "Account name" });
    await expect.element(renameInput).toBeVisible();
    await renameInput.fill("Team Alpha");
    await userEvent.keyboard("{Enter}");

    expect(state.mutateProviderInstance).toHaveBeenCalledWith({
      operation: "upsert",
      instanceId: claudeWorkId,
      instance: {
        driver: ProviderDriverKind.make("claudeAgent"),
        displayName: "Team Alpha",
        enabled: true,
        config: { enabled: true, profileMode: "isolated" },
      },
    });

    state.mutateProviderInstance.mockClear();
    await userEvent.click(page.getByRole("button", { name: "More for Personal Claude" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Rename" }));
    const cancelInput = page.getByRole("textbox", { name: "Account name" });
    await cancelInput.fill("Should Not Save");
    await userEvent.keyboard("{Escape}");
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();

    state.confirm.mockResolvedValueOnce(true);
    await userEvent.click(page.getByRole("button", { name: "More for Work Claude" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Remove" }));
    await vi.waitFor(() => {
      expect(state.confirm).toHaveBeenCalledOnce();
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "remove",
        instanceId: claudeWorkId,
      });
    });
  });

  it("creates isolated Claude and Codex CLI accounts on one-click add", async () => {
    await setup();
    await using screen = await render(panel(), { router: "/settings/accounts" });

    const claudeSection = screen.container.querySelector("#accounts-claude")!;
    const addClaudeButton = [...claudeSection.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add account",
    )!;
    await act(async () => addClaudeButton.click());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "create",
        instance: expect.objectContaining({
          driver: ProviderDriverKind.make("claudeAgent"),
          enabled: true,
          config: { enabled: true, profileMode: "isolated" },
        }),
      }),
    );

    state.mutateProviderInstance.mockClear();
    const codexSection = screen.container.querySelector("#accounts-codex")!;
    const addCodexCliButton = [...codexSection.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Add CLI account",
    )!;
    await act(async () => addCodexCliButton.click());

    expect(state.mutateProviderInstance).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "create",
        instance: expect.objectContaining({
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          config: { enabled: true, setupMode: "existing", profileMode: "isolated" },
        }),
      }),
    );
  });

  it("imports the current local agy login on one click using import-local-agy", async () => {
    await setup();
    await using _screen = await render(panel(), { router: "/settings/accounts" });

    await userEvent.click(page.getByRole("button", { name: "Import current agy login" }));

    await vi.waitFor(() => {
      expect(state.mutateProviderInstance).toHaveBeenCalledWith({
        operation: "upsert",
        instanceId: antigravityDefaultId,
        instance: expect.objectContaining({
          driver: ProviderDriverKind.make("antigravity"),
          enabled: true,
        }),
      });
      expect(state.startAuth).toHaveBeenCalledWith({
        environmentId,
        input: expect.objectContaining({
          instanceId: antigravityDefaultId,
          methodId: "import-local-agy",
        }),
      });
    });
  });

  it("persists periodic usage checks switch and running-session account switch policy", async () => {
    await setup();
    await using _screen = await render(panel(), { router: "/settings/accounts" });

    const usageSwitch = page.getByRole("switch", { name: "Periodic usage checks" });
    await expect.element(usageSwitch).toBeChecked();
    await userEvent.click(usageSwitch);

    expect(state.updateSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        backgroundActivity: expect.objectContaining({
          profile: "custom",
          overrides: expect.objectContaining({
            providerHealthRefreshInterval: Duration.zero,
          }),
        }),
      }),
    );

    state.updateSettings.mockClear();
    const policySelect = page.getByRole("combobox", {
      name: "When switching accounts while sessions are running",
    });
    await userEvent.click(policySelect);
    await userEvent.click(page.getByRole("option", { name: "Keep running sessions" }));

    expect(state.updateSettings).toHaveBeenCalledWith({
      accountSwitchRunningSessions: "keep-running",
    });
  });

  it("offers a one-click Import agy login button in ProviderAuthenticationSection when import-local-agy is advertised", async () => {
    await setup();
    const instanceId = ProviderInstanceId.make("antigravity_imported");
    state.authByInstance.set(String(instanceId), {
      instanceId,
      phase: "idle",
      flowId: null,
      authorizationUrl: null,
      expiresAt: null,
      message: null,
      methods: [
        { id: "oauth-personal", name: "Sign in with Google", description: null, type: "agent" },
        {
          id: "import-local-agy",
          name: "Import local agy login",
          description: null,
          type: "agent",
        },
      ],
    });
    const agyProvider = makeProvider({
      instanceId,
      driver: ProviderDriverKind.make("antigravity"),
      auth: { status: "unauthenticated" },
      setup: { canAuthenticate: true, canInstall: true },
    });

    await using _screen = await render(
      <ProviderAuthenticationSection
        environmentId={environmentId}
        environmentLabel="Workstation"
        instanceId={instanceId}
        provider={agyProvider}
        readOnly={false}
      />,
    );

    const importButton = page.getByRole("button", { name: "Import agy login" });
    await expect.element(importButton).toBeVisible();
    await userEvent.click(importButton);

    expect(state.startAuth).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({
        instanceId,
        methodId: "import-local-agy",
      }),
    });
  });

  it("enforces restart-idle, keep-running, and prompt account switching policies and one-click pool creation", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      accountSwitchRunningSessions: "restart-idle",
      providerInstances: {
        [claudeWorkId]: {
          driver: ProviderDriverKind.make("claudeAgent"),
          displayName: "Work Claude",
          enabled: true,
          config: { enabled: true, profileMode: "isolated" },
        },
      },
    };
    await setProviders([
      makeProvider({
        instanceId: claudeDefaultId,
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated", email: "host@claude.ai" },
      }),
      makeProvider({
        instanceId: claudeWorkId,
        driver: ProviderDriverKind.make("claudeAgent"),
        auth: { status: "authenticated", email: "work@acme.io" },
      }),
    ]);
    await setThreads([
      {
        id: ThreadId.make("thread:idle-1"),
        title: "Idle Feature Thread",
        status: "idle",
        activeRunId: null,
        archivedAt: null,
        settledAt: null,
        providerInstanceId: claudeDefaultId,
        modelSelection: { instanceId: claudeDefaultId, model: "primary-model", options: [] },
      },
      {
        id: ThreadId.make("thread:running-1"),
        title: "Running Build Thread",
        status: "running",
        activeRunId: RunId.make("run:active"),
        archivedAt: null,
        settledAt: null,
        providerInstanceId: claudeDefaultId,
        modelSelection: { instanceId: claudeDefaultId, model: "primary-model", options: [] },
      },
    ]);

    await using screen = await render(panel(), { router: "/settings/accounts" });

    // 1. One-click account pool creation from two enabled Claude accounts.
    await userEvent.click(page.getByRole("button", { name: "Create account pool" }));
    expect(state.mutateProviderPool).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: "create",
        pool: expect.objectContaining({
          driver: ProviderDriverKind.make("claudeAgent"),
          memberInstanceIds: [claudeDefaultId, claudeWorkId],
          strategy: "leastUsed",
          autoFailover: true,
        }),
      }),
    );

    // 2. restart-idle switches default + idle thread only, leaving the running thread untouched.
    await userEvent.click(page.getByRole("button", { name: "Use Work Claude" }));
    await vi.waitFor(() => {
      expect(state.updateSettings).toHaveBeenCalledWith({
        defaultModelSelection: {
          instanceId: claudeWorkId,
          model: "primary-model",
          options: [],
        },
      });
      expect(state.setModelSelection).toHaveBeenCalledTimes(1);
      expect(state.setModelSelection).toHaveBeenCalledWith({
        environmentId,
        input: {
          threadId: ThreadId.make("thread:idle-1"),
          modelSelection: {
            instanceId: claudeWorkId,
            model: "primary-model",
            options: [],
          },
        },
      });
    });

    // 3. prompt policy opens a confirmation dialog before switching.
    state.updateSettings.mockClear();
    state.setModelSelection.mockClear();
    state.settings = {
      ...state.settings,
      accountSwitchRunningSessions: "prompt",
    };
    await screen.rerender(panel());

    await userEvent.click(page.getByRole("button", { name: "Use Work Claude" }));
    await expect.element(page.getByText("Switch Claude account?")).toBeVisible();
    await expect.element(page.getByText("Idle Feature Thread")).toBeVisible();
    expect(state.updateSettings).not.toHaveBeenCalled();

    await userEvent.click(page.getByRole("button", { name: "Keep existing sessions" }));
    await vi.waitFor(() => {
      expect(state.updateSettings).toHaveBeenCalledWith({
        defaultModelSelection: {
          instanceId: claudeWorkId,
          model: "primary-model",
          options: [],
        },
      });
      expect(state.setModelSelection).not.toHaveBeenCalled();
    });
  });
});
