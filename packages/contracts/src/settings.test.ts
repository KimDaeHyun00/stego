import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import { ProviderPoolId } from "./providerPool.ts";
import { ProviderFailoverChainId } from "./providerFailoverChain.ts";
import {
  AccountSwitchRunningSessionsPolicy,
  ClientSettingsPatch,
  ClientSettingsSchema,
  ClaudeSettings,
  CodexSettings,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  homeBackdropOf,
  ProviderProfileMode,
  requiredScopesForProjectMutation,
  requiredScopesForServerSettingsPatch,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);
const decodeCodexSettings = Schema.decodeUnknownSync(CodexSettings);
const decodeAccountSwitchRunningSessionsPolicy = Schema.decodeSync(
  AccountSwitchRunningSessionsPolicy,
);
const decodeProviderProfileMode = Schema.decodeSync(ProviderProfileMode);

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("ClientSettings glass workspace", () => {
  it("is on for settings saved while glass was opt-in", () => {
    expect(decodeClientSettings({ frostedWorkspace: false }).glassWorkspace).toBe(true);
  });

  it("round-trips the opt-out and accepts reset patches", () => {
    const settings = decodeClientSettings({ glassWorkspace: false });

    expect(decodeClientSettings(encodeClientSettings(settings)).glassWorkspace).toBe(false);
    expect(decodeClientSettingsPatch({ glassWorkspace: true })).toEqual({
      glassWorkspace: true,
    });
  });
});

describe("ClientSettings home backdrop", () => {
  it("keeps the landscape for those who had turned it on, until they pick another", () => {
    const backdropOf = (saved: object) => homeBackdropOf(decodeClientSettings(saved));

    expect(backdropOf({})).toBe("horizon");
    expect(backdropOf({ duskLandscape: true })).toBe("landscape");
    expect(backdropOf({ duskLandscape: true, homeBackdrop: "none" })).toBe("none");
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings provider pools", () => {
  it("decodes settings written before pools existed with an empty pool map", () => {
    const settings = decodeServerSettings({});
    expect(settings.providerPools).toEqual({});
  });

  it("round-trips pool config through the settings document", () => {
    const decoded = decodeServerSettings({
      providerPools: {
        "claude-team": {
          driver: "claudeAgent",
          memberInstanceIds: ["claudeAgent", "claude_work"],
          strategy: "earliestReset",
        },
      },
    });
    const pool = decoded.providerPools[ProviderPoolId.make("claude-team")];
    expect(pool?.driver).toBe("claudeAgent");
    expect(pool?.memberInstanceIds).toEqual(["claudeAgent", "claude_work"]);
    expect(pool?.strategy).toBe("earliestReset");
    expect(pool?.autoFailover).toBe(true);
    expect(pool?.stickyThread).toBe(true);
    expect(pool?.enabled).toBe(true);
    expect(encodeServerSettings(decoded).providerPools).toEqual({
      "claude-team": {
        driver: "claudeAgent",
        memberInstanceIds: ["claudeAgent", "claude_work"],
        strategy: "earliestReset",
        autoFailover: true,
        stickyThread: true,
        enabled: true,
      },
    });
  });

  it("decodes per-entry patch values including null removals", () => {
    const patch = decodeServerSettingsPatch({
      providerPools: {
        "claude-team": { driver: "claudeAgent", memberInstanceIds: ["claudeAgent"] },
        "retired-pool": null,
      },
    });
    expect(patch.providerPools?.[ProviderPoolId.make("claude-team")]?.driver).toBe("claudeAgent");
    expect(patch.providerPools?.[ProviderPoolId.make("retired-pool")]).toBeNull();
  });

  it("treats pool writes as a providers-scope change", () => {
    const patch = decodeServerSettingsPatch({
      providerPools: { "claude-team": { driver: "claudeAgent" } },
    });
    expect(requiredScopesForServerSettingsPatch(patch)).toContain("providers:manage");
  });
});

describe("ServerSettings failover chains", () => {
  it("decodes settings written before chains existed with an empty chain map", () => {
    expect(decodeServerSettings({}).providerFailoverChains).toEqual({});
  });

  it("round-trips chain config and per-entry patch values", () => {
    const decoded = decodeServerSettings({
      providerFailoverChains: {
        chain_claude_codex: {
          displayName: "Claude then Codex",
          hops: [{ poolId: "claude-team" }, { poolId: "codex-overflow" }],
        },
      },
    });
    const configured =
      decoded.providerFailoverChains[ProviderFailoverChainId.make("chain_claude_codex")];
    expect(configured?.enabled).toBe(true);
    expect(configured?.returnToPreferred).toBe(false);
    expect(configured?.hops).toHaveLength(2);

    const patch = decodeServerSettingsPatch({
      providerFailoverChains: {
        chain_claude_codex: {
          hops: [{ poolId: "claude-team" }, { poolId: "codex-overflow" }],
        },
        retired_chain: null,
      },
    });
    expect(Object.values(patch.providerFailoverChains ?? {})[0]?.hops).toHaveLength(2);
    expect(
      patch.providerFailoverChains?.[ProviderFailoverChainId.make("retired_chain")],
    ).toBeNull();
    expect(requiredScopesForServerSettingsPatch(patch)).toContain("providers:manage");
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);

describe("provider profileMode and account switch running sessions policy", () => {
  it("defaults accountSwitchRunningSessions to restart-idle for existing settings and round-trips patches", () => {
    expect(DEFAULT_UNIFIED_SETTINGS.accountSwitchRunningSessions).toBe("restart-idle");
    expect(decodeClientSettings({}).accountSwitchRunningSessions).toBe("restart-idle");

    for (const policy of ["restart-idle", "keep-running", "prompt"] as const) {
      expect(decodeAccountSwitchRunningSessionsPolicy(policy)).toBe(policy);
      const settings = decodeClientSettings({ accountSwitchRunningSessions: policy });
      expect(settings.accountSwitchRunningSessions).toBe(policy);
      expect(
        decodeClientSettings(encodeClientSettings(settings)).accountSwitchRunningSessions,
      ).toBe(policy);
      expect(decodeClientSettingsPatch({ accountSwitchRunningSessions: policy })).toEqual({
        accountSwitchRunningSessions: policy,
      });
    }

    expect(() => decodeClientSettings({ accountSwitchRunningSessions: "invalid" })).toThrow();
    expect(() => decodeClientSettingsPatch({ accountSwitchRunningSessions: "invalid" })).toThrow();
  });

  it("keeps profileMode optional, hidden in form metadata, and validated on Claude and Codex settings", () => {
    expect(decodeClaudeSettings({}).profileMode).toBeUndefined();
    expect(decodeCodexSettings({}).profileMode).toBeUndefined();

    for (const mode of ["default", "isolated"] as const) {
      expect(decodeProviderProfileMode(mode)).toBe(mode);
      expect(decodeClaudeSettings({ profileMode: mode }).profileMode).toBe(mode);
      expect(decodeCodexSettings({ profileMode: mode }).profileMode).toBe(mode);
    }

    expect(() => decodeClaudeSettings({ profileMode: "custom" })).toThrow();
    expect(() => decodeCodexSettings({ profileMode: "custom" })).toThrow();

    expect(
      Schema.resolveAnnotationsKey(ClaudeSettings.fields.profileMode)?.providerSettingsForm?.hidden,
    ).toBe(true);
    expect(
      Schema.resolveAnnotationsKey(CodexSettings.fields.profileMode)?.providerSettingsForm?.hidden,
    ).toBe(true);
  });
});

describe("ServerSettings workflowsEnabled default", () => {
  it("enables Stego Ponytail by default and preserves an explicit opt-out", () => {
    expect(decodeServerSettings({}).ponytail).toBe(true);
    const disabled = decodeServerSettings({ ponytail: false });
    expect(decodeServerSettings(encodeServerSettings(disabled)).ponytail).toBe(false);
    expect(decodeServerSettingsPatch({ ponytail: false })).toEqual({ ponytail: false });
  });

  it("enables Stego Playbook by default and preserves an explicit opt-out", () => {
    expect(decodeServerSettings({}).playbook).toBe(true);
    const disabled = decodeServerSettings({ playbook: false });
    expect(decodeServerSettings(encodeServerSettings(disabled)).playbook).toBe(false);
    expect(decodeServerSettingsPatch({ playbook: false })).toEqual({ playbook: false });
  });

  it("defaults workflowsEnabled to true and preserves explicit false overrides", () => {
    expect(DEFAULT_SERVER_SETTINGS.workflowsEnabled).toBe(true);
    expect(decodeServerSettings({}).workflowsEnabled).toBe(true);

    const disabled = decodeServerSettings({ workflowsEnabled: false });
    expect(disabled.workflowsEnabled).toBe(false);
    expect(decodeServerSettings(encodeServerSettings(disabled)).workflowsEnabled).toBe(false);
    expect(decodeServerSettingsPatch({ workflowsEnabled: false })).toEqual({
      workflowsEnabled: false,
    });
    expect(decodeServerSettingsPatch({ workflowsEnabled: true })).toEqual({
      workflowsEnabled: true,
    });
  });
});
