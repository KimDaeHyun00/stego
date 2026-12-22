import {
  DEFAULT_UNIFIED_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  RunId,
  ThreadId,
  type ServerProvider,
  type UnifiedSettings,
} from "@stego-dev/contracts";
import * as Duration from "effect/Duration";
import { describe, expect, it } from "vite-plus/test";

import {
  ANTIGRAVITY_DRIVER_KIND,
  CLAUDE_DRIVER_KIND,
  CODEX_DRIVER_KIND,
  buildAccountRenameInstance,
  buildAccountSwitchModelSelection,
  buildDriverAccountSectionView,
  buildIsolatedAccountCreatePayload,
  buildOtherProvidersSummary,
  buildPeriodicUsageChecksPatch,
  buildQuickFailoverPoolCreatePayload,
  classifyDriverThreadsForAccountSwitch,
  extractUsageSummary,
  filterAccountCards,
  isPeriodicUsageChecksEnabled,
  resolveAntigravityImportTarget,
  resolveEnvironmentPlatformLabel,
} from "./ProviderAccountsPanel.logic";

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
        slug: "default-model",
        name: "Default Model",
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

describe("ProviderAccountsPanel.logic", () => {
  it("classifies system default and managed accounts with pools, active state, and usage windows", () => {
    const claudeDefault = ProviderInstanceId.make("claudeAgent");
    const claudeWork = ProviderInstanceId.make("claudeAgent_work");
    const poolId = ProviderPoolId.make("claude_pool");
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      defaultModelSelection: {
        instanceId: claudeWork,
        model: "claude-sonnet-4-5",
        options: [],
      },
      providerInstances: {
        [claudeWork]: {
          driver: CLAUDE_DRIVER_KIND,
          displayName: "Work Claude",
          enabled: true,
          config: { enabled: true, profileMode: "isolated" },
        },
      },
      providerPools: {
        [poolId]: {
          driver: CLAUDE_DRIVER_KIND,
          displayName: "Claude Rotation",
          enabled: true,
          strategy: "leastUsed",
          autoFailover: true,
          stickyThread: true,
          memberInstanceIds: [claudeDefault, claudeWork],
        },
      },
    };
    const serverProviders: ReadonlyArray<ServerProvider> = [
      makeProvider({
        instanceId: claudeDefault,
        driver: CLAUDE_DRIVER_KIND,
        auth: { status: "authenticated", email: "personal@example.com", label: "Claude Max" },
        usageLimits: {
          checkedAt: "2026-12-22T00:00:00.000Z",
          windows: [
            {
              id: "seven_day",
              kind: "weekly",
              label: "7-day limit",
              usedPercent: 40,
            },
            {
              id: "five_hour",
              kind: "session",
              label: "5-hour limit",
              usedPercent: 25,
            },
          ],
        },
      }),
      makeProvider({
        instanceId: claudeWork,
        driver: CLAUDE_DRIVER_KIND,
        auth: { status: "authenticated", email: "work@acme.io", workspaceId: "Acme Org" },
      }),
    ];

    const section = buildDriverAccountSectionView({
      driver: CLAUDE_DRIVER_KIND,
      settings,
      serverProviders,
      environmentPlatformLabel: resolveEnvironmentPlatformLabel("windows", "My PC"),
      nowMs: Date.parse("2026-12-22T01:00:00.000Z"),
    });

    expect(section.systemDefault.isDefault).toBe(true);
    expect(section.systemDefault.email).toBe("personal@example.com");
    expect(section.systemDefault.isActive).toBe(false);
    expect(section.systemDefault.environmentBadge).toBe("Windows");
    expect(
      section.systemDefault.usageWindows.map((w) => [w.shortLabel, w.remainingPercent]),
    ).toEqual([
      ["5h", 75],
      ["7d", 60],
    ]);

    expect(section.managedAccounts).toHaveLength(1);
    expect(section.managedAccounts[0]).toMatchObject({
      instanceId: claudeWork,
      displayName: "Work Claude",
      email: "work@acme.io",
      organizationLabel: "Acme Org",
      profileKind: "isolated",
      isActive: true,
      poolNames: ["Claude Rotation"],
    });
    expect(section.canOpenFailoverPool).toBe(true);
    expect(section.pooledAccountCount).toBe(2);
  });

  it("filters accounts by display name, email, instance id, auth type, and pool name", () => {
    const workId = ProviderInstanceId.make("codex_work");
    const teamId = ProviderInstanceId.make("codex_team");
    const poolId = ProviderPoolId.make("codex_failover");
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [workId]: {
          driver: CODEX_DRIVER_KIND,
          displayName: "Work CLI",
          enabled: true,
          config: { enabled: true, setupMode: "existing", profileMode: "isolated" },
        },
        [teamId]: {
          driver: CODEX_DRIVER_KIND,
          displayName: "ChatGPT Team",
          enabled: true,
          config: { enabled: true, setupMode: "managed" },
        },
      },
      providerPools: {
        [poolId]: {
          driver: CODEX_DRIVER_KIND,
          displayName: "Enterprise Pool",
          enabled: true,
          strategy: "roundRobin",
          autoFailover: true,
          stickyThread: true,
          memberInstanceIds: [teamId],
        },
      },
    };
    const serverProviders: ReadonlyArray<ServerProvider> = [
      makeProvider({
        instanceId: workId,
        driver: CODEX_DRIVER_KIND,
        auth: { status: "authenticated", email: "dev@work.io", label: "API Key" },
      }),
      makeProvider({
        instanceId: teamId,
        driver: CODEX_DRIVER_KIND,
        auth: { status: "authenticated", email: "team@corp.com", label: "ChatGPT Plus" },
      }),
    ];

    const section = buildDriverAccountSectionView({
      driver: CODEX_DRIVER_KIND,
      settings,
      serverProviders,
      environmentPlatformLabel: "macOS",
    });

    expect(filterAccountCards(section.managedAccounts, "")).toHaveLength(2);
    expect(
      filterAccountCards(section.managedAccounts, "dev@work.io").map((a) => a.instanceId),
    ).toEqual([workId]);
    expect(
      filterAccountCards(section.managedAccounts, "enterprise pool").map((a) => a.instanceId),
    ).toEqual([teamId]);
    expect(
      filterAccountCards(section.managedAccounts, "codex_work api").map((a) => a.instanceId),
    ).toEqual([workId]);
    expect(filterAccountCards(section.managedAccounts, "chatgpt")).toHaveLength(1);
    expect(filterAccountCards(section.managedAccounts, "nonexistent")).toHaveLength(0);
  });

  it("builds one-click isolated account creation payloads without clashing with existing ids", () => {
    const claudePayload = buildIsolatedAccountCreatePayload({
      driver: CLAUDE_DRIVER_KIND,
      existingInstances: {},
    });
    expect(claudePayload.instance).toMatchObject({
      driver: CLAUDE_DRIVER_KIND,
      enabled: true,
      config: { enabled: true, profileMode: "isolated" },
    });
    expect(String(claudePayload.instanceId)).not.toBe("claudeAgent");

    const codexPayload = buildIsolatedAccountCreatePayload({
      driver: CODEX_DRIVER_KIND,
      existingInstances: {
        [ProviderInstanceId.make("codex_codex_cli_2")]: {
          driver: CODEX_DRIVER_KIND,
          displayName: "Codex CLI 2",
          enabled: true,
        },
      },
    });
    expect(codexPayload.instance).toMatchObject({
      driver: CODEX_DRIVER_KIND,
      enabled: true,
      config: { enabled: true, setupMode: "existing", profileMode: "isolated" },
    });
    expect(String(codexPayload.instanceId)).not.toBe("codex_codex_cli_2");
  });

  it("targets the default Antigravity instance when unauthenticated, and creates an isolated one when authenticated", () => {
    const defaultId = ProviderInstanceId.make("antigravity");

    const whenDisabled = resolveAntigravityImportTarget({
      settings: DEFAULT_UNIFIED_SETTINGS,
      serverProviders: [],
    });
    expect(whenDisabled.kind).toBe("default");
    expect(whenDisabled.instanceId).toBe(defaultId);
    if (whenDisabled.kind === "default") {
      expect(whenDisabled.needsUpsert).toBe(true);
      expect(whenDisabled.instance.enabled).toBe(true);
    }

    const whenAuthenticated = resolveAntigravityImportTarget({
      settings: {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [defaultId]: {
            driver: ANTIGRAVITY_DRIVER_KIND,
            enabled: true,
            config: { enabled: true, authMethod: "oauth-personal" },
          },
        },
      },
      serverProviders: [
        makeProvider({
          instanceId: defaultId,
          driver: ANTIGRAVITY_DRIVER_KIND,
          auth: { status: "authenticated", email: "user@gmail.com" },
        }),
      ],
    });
    expect(whenAuthenticated.kind).toBe("create-isolated");
    expect(whenAuthenticated.instanceId).not.toBe(defaultId);
    expect(whenAuthenticated.instance).toMatchObject({
      driver: ANTIGRAVITY_DRIVER_KIND,
      enabled: true,
      config: { enabled: true, authMethod: "oauth-personal" },
    });
  });

  it("builds periodic usage check patches, rename updates, switch model selections, and other provider summaries", () => {
    expect(isPeriodicUsageChecksEnabled(DEFAULT_UNIFIED_SETTINGS)).toBe(true);
    const disabledPatch = buildPeriodicUsageChecksPatch(DEFAULT_UNIFIED_SETTINGS, false);
    expect(
      Duration.toMillis(disabledPatch.backgroundActivity.overrides.providerHealthRefreshInterval!),
    ).toBe(0);
    expect(
      isPeriodicUsageChecksEnabled({
        ...DEFAULT_UNIFIED_SETTINGS,
        ...disabledPatch,
      }),
    ).toBe(false);

    const restoredPatch = buildPeriodicUsageChecksPatch(
      { ...DEFAULT_UNIFIED_SETTINGS, ...disabledPatch },
      true,
    );
    expect(
      restoredPatch.backgroundActivity.overrides.providerHealthRefreshInterval,
    ).toBeUndefined();

    const renamed = buildAccountRenameInstance(
      { driver: CLAUDE_DRIVER_KIND, displayName: "Old", enabled: true },
      "  New Name  ",
    );
    expect(renamed.displayName).toBe("New Name");
    const cleared = buildAccountRenameInstance(renamed, "   ");
    expect("displayName" in cleared).toBe(false);

    const selection = buildAccountSwitchModelSelection(
      ProviderInstanceId.make("claudeAgent"),
      makeProvider({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: CLAUDE_DRIVER_KIND,
        models: [
          { slug: "claude-haiku", name: "Haiku", isCustom: false, capabilities: null },
          {
            slug: "claude-sonnet-4-5",
            name: "Sonnet",
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
      }),
    );
    expect(selection).toEqual({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-5",
      options: [],
    });

    const summary = buildOtherProvidersSummary({
      settings: {
        providerInstances: {
          [ProviderInstanceId.make("claudeAgent")]: { driver: CLAUDE_DRIVER_KIND, enabled: true },
          [ProviderInstanceId.make("opencode_1")]: {
            driver: ProviderDriverKind.make("opencode"),
            displayName: "OpenCode",
            enabled: true,
          },
        },
      },
      serverProviders: [],
    });
    expect(summary).toHaveLength(1);
    expect(summary[0]?.label).toBe("OpenCode");
    expect(extractUsageSummary(undefined)).toEqual([]);
  });

  it("classifies idle vs running threads for account switching and preserves compatible models", () => {
    const claudeDefault = ProviderInstanceId.make("claudeAgent");
    const claudeWork = ProviderInstanceId.make("claudeAgent_work");
    const codexDefault = ProviderInstanceId.make("codex");
    const settings: UnifiedSettings = {
      ...DEFAULT_UNIFIED_SETTINGS,
      providerInstances: {
        [claudeWork]: {
          driver: CLAUDE_DRIVER_KIND,
          displayName: "Work Claude",
          enabled: true,
          config: { enabled: true, profileMode: "isolated" },
        },
      },
    };
    const targetLiveProvider = makeProvider({
      instanceId: claudeWork,
      driver: CLAUDE_DRIVER_KIND,
      models: [
        {
          slug: "claude-sonnet-4-5",
          name: "Sonnet",
          isCustom: false,
          isDefault: true,
          capabilities: null,
        },
        { slug: "claude-opus-4-6", name: "Opus", isCustom: false, capabilities: null },
      ],
    });
    const fallbackModelSelection = {
      instanceId: claudeWork,
      model: "claude-sonnet-4-5",
      options: [],
    };
    const threads = [
      {
        id: ThreadId.make("thread:idle-keep-model"),
        title: "Refactor auth",
        status: "idle" as const,
        activeRunId: null,
        archivedAt: null,
        settledAt: null,
        providerInstanceId: claudeDefault,
        modelSelection: { instanceId: claudeDefault, model: "claude-opus-4-6", options: [] },
      },
      {
        id: ThreadId.make("thread:idle-fallback-model"),
        title: "Legacy model chat",
        status: "completed" as const,
        activeRunId: null,
        archivedAt: null,
        settledAt: null,
        providerInstanceId: claudeDefault,
        modelSelection: { instanceId: claudeDefault, model: "claude-legacy-model", options: [] },
      },
      {
        id: ThreadId.make("thread:running"),
        title: "Active build fix",
        status: "running" as const,
        activeRunId: RunId.make("run:1"),
        archivedAt: null,
        settledAt: null,
        providerInstanceId: claudeDefault,
        modelSelection: { instanceId: claudeDefault, model: "claude-sonnet-4-5", options: [] },
      },
      {
        id: ThreadId.make("thread:pooled"),
        title: "Pooled session",
        status: "idle" as const,
        activeRunId: null,
        archivedAt: null,
        settledAt: null,
        providerInstanceId: claudeDefault,
        modelSelection: {
          instanceId: claudeDefault,
          model: "claude-sonnet-4-5",
          poolId: ProviderPoolId.make("claude_pool"),
        },
      },
      {
        id: ThreadId.make("thread:other-driver"),
        title: "Codex thread",
        status: "idle" as const,
        activeRunId: null,
        archivedAt: null,
        settledAt: null,
        providerInstanceId: codexDefault,
        modelSelection: { instanceId: codexDefault, model: "gpt-5-codex", options: [] },
      },
      {
        id: ThreadId.make("thread:already-target"),
        title: "Already work",
        status: "idle" as const,
        activeRunId: null,
        archivedAt: null,
        settledAt: null,
        providerInstanceId: claudeWork,
        modelSelection: { instanceId: claudeWork, model: "claude-sonnet-4-5", options: [] },
      },
    ];

    const impact = classifyDriverThreadsForAccountSwitch({
      driver: CLAUDE_DRIVER_KIND,
      targetInstanceId: claudeWork,
      targetLiveProvider,
      fallbackModelSelection,
      settings,
      serverProviders: [targetLiveProvider],
      threads,
    });

    expect(impact.idleThreads).toEqual([
      {
        id: ThreadId.make("thread:idle-keep-model"),
        title: "Refactor auth",
        currentInstanceId: claudeDefault,
        nextModelSelection: { instanceId: claudeWork, model: "claude-opus-4-6", options: [] },
      },
      {
        id: ThreadId.make("thread:idle-fallback-model"),
        title: "Legacy model chat",
        currentInstanceId: claudeDefault,
        nextModelSelection: fallbackModelSelection,
      },
    ]);
    expect(impact.runningThreads).toEqual([
      {
        id: ThreadId.make("thread:running"),
        title: "Active build fix",
        currentInstanceId: claudeDefault,
      },
    ]);
  });

  it("builds a one-click failover pool payload when two or more enabled accounts exist", () => {
    const claudeDefault = ProviderInstanceId.make("claudeAgent");
    const claudeWork = ProviderInstanceId.make("claudeAgent_work");
    const section = buildDriverAccountSectionView({
      driver: CLAUDE_DRIVER_KIND,
      settings: {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerInstances: {
          [claudeWork]: {
            driver: CLAUDE_DRIVER_KIND,
            displayName: "Work Claude",
            enabled: true,
          },
        },
      },
      serverProviders: [],
      environmentPlatformLabel: "Windows",
    });

    const payload = buildQuickFailoverPoolCreatePayload({
      driver: CLAUDE_DRIVER_KIND,
      section,
      existingPools: {},
    });
    expect(payload).toEqual({
      poolId: ProviderPoolId.make("claudeAgent_pool"),
      pool: {
        driver: CLAUDE_DRIVER_KIND,
        memberInstanceIds: [claudeDefault, claudeWork],
        strategy: "leastUsed",
        autoFailover: true,
        stickyThread: true,
        enabled: true,
      },
    });
  });
});
