import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  type ProviderPoolMutation,
  type ProviderPoolState,
  type ServerProvider,
  type UnifiedSettings,
} from "@stego-dev/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providersAtom: null as unknown as Atom.Atom<ReadonlyArray<ServerProvider>>,
  poolStatesQueryKey: { query: "providerPoolStates" },
  poolStates: [] as ReadonlyArray<ProviderPoolState>,
  settings: null as unknown as UnifiedSettings,
  canManageProviders: true,
  persistPool:
    vi.fn<
      (
        mutation: ProviderPoolMutation,
      ) => Promise<AsyncResult.AsyncResult<Record<string, unknown>, unknown>>
    >(),
  updateSettings: vi.fn(),
  confirm: vi.fn<() => Promise<boolean>>(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  const providersAtom = Atom.make<ReadonlyArray<ServerProvider>>([]);
  state.providersAtom = providersAtom;
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providersValueAtom: (() => providersAtom) as never,
      providerPoolStates: (() => state.poolStatesQueryKey) as never,
    } as never,
  };
});

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => ({
    data: request === state.poolStatesQueryKey ? { pools: state.poolStates } : null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => state.settings) as never,
  usePersistEnvironmentProviderPoolMutation: (() => state.persistPool) as never,
}));

vi.mock(import("../../state/session"), async (original) => {
  const scope = () => state.canManageProviders;
  return {
    ...(await original()),
    useEnvironmentScope: scope as never,
    readEnvironmentScope: scope as never,
  };
});

vi.mock(import("../../state/managedPolicy"), async (original) => ({
  ...(await original()),
  useManagedPolicy: (() => null) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.updateSettings) as never,
}));

vi.mock(import("~/localApi"), async (original) => {
  const api = { dialogs: { confirm: state.confirm } };
  return {
    ...(await original()),
    readLocalApi: (() => api) as never,
    ensureLocalApi: (() => api) as never,
  };
});

vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  SettingsSection: (({
    id,
    title,
    description,
    headerAction,
    children,
  }: {
    id?: string;
    title: string;
    description?: ReactNode;
    headerAction?: ReactNode;
    children: ReactNode;
  }) => (
    <section id={id}>
      <h2>{title}</h2>
      {description}
      {headerAction}
      {children}
    </section>
  )) as never,
  SettingsRow: (({
    id,
    title,
    description,
    control,
    children,
  }: {
    id?: string;
    title: ReactNode;
    description?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div id={id}>
      <h3>{title}</h3>
      {description}
      {control}
      {children}
    </div>
  )) as never,
}));

import { ProviderPoolsSettings } from "./ProviderPoolsSettings";

const environmentId = EnvironmentId.make("env-pools");
const codexDriver = ProviderDriverKind.make("codex");
const codexPrimaryId = ProviderInstanceId.make("codex");
const codexWorkId = ProviderInstanceId.make("codex_work");
const poolId = ProviderPoolId.make("codex_team");

async function setup() {
  await page.viewport(1024, 800);
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.poolStates = [];
  state.canManageProviders = true;
  state.persistPool.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.updateSettings.mockReset().mockResolvedValue(AsyncResult.success({}));
  state.confirm.mockReset().mockResolvedValue(false);
}

async function mountPoolsSettings() {
  const registry = AtomRegistry.make();
  const screen = await render(
    <RegistryContext.Provider value={registry}>
      <ProviderPoolsSettings
        environmentId={environmentId}
        environmentLabel="Local device"
        readOnly={false}
      />
    </RegistryContext.Provider>,
  );
  const disposeScreen = screen[Symbol.asyncDispose].bind(screen);
  return Object.assign(screen, {
    async [Symbol.asyncDispose]() {
      try {
        await disposeScreen();
      } finally {
        registry.dispose();
      }
    },
  });
}

describe("ProviderPoolsSettings", () => {
  it("shows non-sticky and custom rotation threshold metadata, in-flight badge, and threshold-aware usage bar tone", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexPrimaryId]: {
          driver: codexDriver,
          displayName: "Codex Primary",
          enabled: true,
        },
        [codexWorkId]: {
          driver: codexDriver,
          displayName: "Codex Work",
          enabled: true,
        },
      },
      providerPools: {
        [poolId]: {
          driver: codexDriver,
          displayName: "Codex Team Pool",
          memberInstanceIds: [codexPrimaryId, codexWorkId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: false,
          enabled: true,
          exhaustionThreshold: 0.85,
        },
      },
    };
    state.poolStates = [
      {
        poolId,
        members: [
          {
            instanceId: codexPrimaryId,
            eligible: true,
            effectiveUsedFraction: 0.86,
            windows: [],
            inFlight: 2,
          },
          {
            instanceId: codexWorkId,
            eligible: true,
            effectiveUsedFraction: 0.72,
            windows: [],
            inFlight: 0,
          },
        ],
      },
    ];

    await using screen = await mountPoolsSettings();
    const user = userEvent.setup();

    await expect.element(screen.getByText("Codex Team Pool")).toBeVisible();
    expect(screen.container.textContent).toContain("Non-sticky");
    expect(screen.container.textContent).toContain("Rotate at 85%");
    expect(screen.container.textContent).toContain("2 of 2 accounts available");

    await user.click(screen.getByRole("button", { name: /Codex Team Pool/ }));

    await expect.element(screen.getByText("Codex Primary")).toBeVisible();
    await expect.element(screen.getByText("2 active")).toBeVisible();
    await expect.element(screen.getByText("86% used")).toBeVisible();
    await expect.element(screen.getByText("72% used")).toBeVisible();

    const destructiveBar = screen.container.querySelector(".bg-destructive");
    const warningBar = screen.container.querySelector(".bg-warning");
    expect(destructiveBar).not.toBeNull();
    expect(warningBar).not.toBeNull();
  });

  it("validates exhaustionThreshold in the editor dialog and persists 0.85 when set to 85", async () => {
    await setup();
    state.settings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [codexPrimaryId]: {
          driver: codexDriver,
          displayName: "Codex Primary",
          enabled: true,
        },
        [codexWorkId]: {
          driver: codexDriver,
          displayName: "Codex Work",
          enabled: true,
        },
      },
      providerPools: {
        [poolId]: {
          driver: codexDriver,
          displayName: "Codex Team Pool",
          memberInstanceIds: [codexPrimaryId, codexWorkId],
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
      },
    };

    await using screen = await mountPoolsSettings();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await expect.element(page.getByRole("heading", { name: "Edit pool" })).toBeVisible();
    await expect
      .element(page.getByText(/re-select by pool policy on each turn or worker/))
      .toBeVisible();

    const thresholdInput = page.getByLabelText("Rotation threshold");
    await expect.element(thresholdInput).toHaveValue(95);

    await user.clear(thresholdInput);
    await user.type(thresholdInput, "10");
    await user.click(page.getByRole("button", { name: "Save pool" }));

    await expect.element(page.getByText("Enter a whole number between 50 and 100.")).toBeVisible();
    expect(state.persistPool).not.toHaveBeenCalled();

    await user.clear(thresholdInput);
    await user.type(thresholdInput, "85");
    await user.click(page.getByRole("button", { name: "Save pool" }));

    await vi.waitFor(() => expect(state.persistPool).toHaveBeenCalledTimes(1));
    expect(state.persistPool).toHaveBeenCalledWith({
      operation: "upsert",
      poolId,
      pool: expect.objectContaining({
        driver: codexDriver,
        displayName: "Codex Team Pool",
        memberInstanceIds: [codexPrimaryId, codexWorkId],
        strategy: "leastUsed",
        autoFailover: true,
        stickyThread: true,
        enabled: true,
        exhaustionThreshold: 0.85,
      }),
    });
  });
});
