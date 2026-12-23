import {
  DEFAULT_MODEL_BY_PROVIDER,
  ProviderDriverKind,
  ProviderFailoverChainId,
  ProviderInstanceId,
  ProviderPoolId,
  type PoolMemberState,
  type ProviderInstanceConfig,
  type ProviderPoolStrategy,
  type ServerProvider,
} from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";
import { m } from "./i18n/messages";
import { deriveProviderInstanceEntries, type ProviderInstanceEntry } from "./providerInstances";
import {
  derivePoolId,
  derivePoolPickerEntries,
  parsePoolPickerKey,
  poolPickerKey,
  quickCreatableDrivers,
  quickCreateMembers,
  readPool,
  resolvePoolRepresentativeInstance,
  validatePoolId,
} from "./providerPools";
import { resolveChainFirstHopSelection } from "./components/bots/botModelOptions";

const codex = ProviderDriverKind.make("codex");
const claude = ProviderDriverKind.make("claudeAgent");

function instanceEntry(
  instanceId: string,
  input: {
    driver?: ProviderDriverKind;
    enabled?: boolean;
    availability?: ServerProvider["availability"];
    status?: ServerProvider["status"];
    installed?: boolean;
  } = {},
): ProviderInstanceEntry {
  const [entry] = deriveProviderInstanceEntries([
    {
      instanceId: ProviderInstanceId.make(instanceId),
      driver: input.driver ?? codex,
      enabled: input.enabled ?? true,
      installed: input.installed ?? true,
      version: null,
      status: input.status ?? "ready",
      ...(input.availability ? { availability: input.availability } : {}),
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "gpt-5.5", name: "GPT 5.5", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    },
  ]);
  if (!entry) throw new Error("missing test instance entry");
  return entry;
}

describe("validatePoolId", () => {
  it("accepts a unique slug and rejects malformed or duplicate ids", () => {
    const existing = new Set(["taken"]);

    expect(validatePoolId("team-alpha", existing, m)).toBeNull();
    expect(validatePoolId("", existing, m)).toBe("Pool ID is required.");
    expect(validatePoolId("9team", existing, m)).toBe(
      "Pool ID must start with a letter and use only letters, digits, '-', or '_'.",
    );
    expect(validatePoolId("has space", existing, m)).toBe(
      "Pool ID must start with a letter and use only letters, digits, '-', or '_'.",
    );
    expect(validatePoolId("taken", existing, m)).toBe("A pool with this ID already exists.");
    expect(validatePoolId(`p${"x".repeat(64)}`, existing, m)).toBe(
      "Pool ID must be 64 characters or fewer.",
    );
  });
});

describe("derivePoolId", () => {
  it("uses the label slug, falls back to the driver pool slug, and avoids collisions", () => {
    expect(derivePoolId(codex, "Team Alpha", new Set())).toBe("codex_team_alpha");
    expect(derivePoolId(codex, "///", new Set())).toBe("codex_pool");
    expect(derivePoolId(codex, "Team Alpha", new Set(["codex_team_alpha"]))).toBe(
      "codex_team_alpha_2",
    );
  });
});

describe("pool picker keys", () => {
  it("round-trips only valid pool slugs", () => {
    const poolId = ProviderPoolId.make("team-alpha");
    expect(parsePoolPickerKey(poolPickerKey(poolId))).toBe(poolId);
    expect(parsePoolPickerKey("codex")).toBeNull();
    expect(parsePoolPickerKey("pool:9bad")).toBeNull();
  });
});

describe("quickCreateMembers", () => {
  it("puts the driver's default slot first and ignores other drivers", () => {
    const instances: Record<string, ProviderInstanceConfig> = {
      codex_work: { driver: codex },
      claudeAgent: { driver: claude },
      codex_home: { driver: codex },
    };

    expect(quickCreateMembers(codex, instances)).toEqual([
      ProviderInstanceId.make("codex"),
      ProviderInstanceId.make("codex_work"),
      ProviderInstanceId.make("codex_home"),
    ]);
  });
});

describe("quickCreatableDrivers", () => {
  it("offers drivers with at least two accounts until that driver already has a pool", () => {
    const instances: Record<string, ProviderInstanceConfig> = {
      codex_work: { driver: codex },
      claude_work: { driver: claude },
    };
    const input = { instances, drivers: [codex, claude] as const };

    expect(quickCreatableDrivers({ ...input, pools: {} })).toEqual([
      {
        driver: codex,
        memberInstanceIds: [
          ProviderInstanceId.make("codex"),
          ProviderInstanceId.make("codex_work"),
        ],
      },
      {
        driver: claude,
        memberInstanceIds: [
          ProviderInstanceId.make("claudeAgent"),
          ProviderInstanceId.make("claude_work"),
        ],
      },
    ]);
    expect(
      quickCreatableDrivers({
        ...input,
        pools: {
          "codex-team": {
            driver: codex,
            memberInstanceIds: [],
            strategy: "priority",
            autoFailover: true,
            stickyThread: true,
            enabled: true,
          },
        },
      }),
    ).toEqual([
      {
        driver: claude,
        memberInstanceIds: [
          ProviderInstanceId.make("claudeAgent"),
          ProviderInstanceId.make("claude_work"),
        ],
      },
    ]);
  });
});

describe("resolvePoolRepresentativeInstance", () => {
  it("prefers the first picker-ready member in pool order", () => {
    const entries = [
      instanceEntry("codex", { status: "error" }),
      instanceEntry("codex_work"),
      instanceEntry("codex_home"),
    ];

    expect(
      resolvePoolRepresentativeInstance(
        [
          ProviderInstanceId.make("codex"),
          ProviderInstanceId.make("codex_work"),
          ProviderInstanceId.make("codex_home"),
        ],
        entries,
      ),
    ).toBe(ProviderInstanceId.make("codex_work"));
  });

  it("falls back to an enabled available member when none is picker-ready", () => {
    const entries = [
      instanceEntry("codex", { enabled: false }),
      instanceEntry("codex_work", { status: "error" }),
    ];

    expect(
      resolvePoolRepresentativeInstance(
        [ProviderInstanceId.make("codex"), ProviderInstanceId.make("codex_work")],
        entries,
      ),
    ).toBe(ProviderInstanceId.make("codex_work"));
  });

  it("returns null for missing, disabled, or unavailable members", () => {
    const entries = [
      instanceEntry("codex", { enabled: false }),
      instanceEntry("codex_work", { availability: "unavailable" }),
    ];

    expect(
      resolvePoolRepresentativeInstance(
        [
          ProviderInstanceId.make("codex"),
          ProviderInstanceId.make("codex_missing"),
          ProviderInstanceId.make("codex_work"),
        ],
        entries,
      ),
    ).toBeNull();
  });
});

describe("derivePoolPickerEntries", () => {
  it("omits disabled and unrepresentable pools and carries picker branding", () => {
    const entries = [instanceEntry("codex"), instanceEntry("codex_work")];
    const derived = derivePoolPickerEntries({
      instanceEntries: entries,
      pools: {
        "codex-team": {
          driver: codex,
          displayName: "Codex team",
          accentColor: "#123456",
          memberInstanceIds: [ProviderInstanceId.make("codex_work")],
          strategy: "priority",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
        "codex-off": {
          driver: codex,
          memberInstanceIds: [ProviderInstanceId.make("codex")],
          strategy: "priority",
          autoFailover: true,
          stickyThread: true,
          enabled: false,
        },
        "codex-empty": {
          driver: codex,
          memberInstanceIds: [],
          strategy: "priority",
          autoFailover: true,
          stickyThread: true,
          enabled: true,
        },
      },
    });

    expect(derived).toEqual([
      {
        poolId: ProviderPoolId.make("codex-team"),
        driverKind: codex,
        displayName: "Codex team",
        accentColor: "#123456",
        memberInstanceIds: [ProviderInstanceId.make("codex_work")],
        representativeInstanceId: ProviderInstanceId.make("codex_work"),
      },
    ]);
  });
});

describe("readPool", () => {
  const NOW = 1_000_000;
  const member = (
    instanceId: string,
    usedFraction: number,
    resetAtMs: number,
    extra: Partial<PoolMemberState> = {},
  ): PoolMemberState => ({
    instanceId: ProviderInstanceId.make(instanceId),
    eligible: usedFraction < 0.95 && extra.cooldown === undefined,
    effectiveUsedFraction: usedFraction,
    windows: [{ kind: "session", usedFraction, resetAtMs: NOW + resetAtMs }],
    ...extra,
  });
  const read = (
    members: ReadonlyArray<PoolMemberState>,
    {
      strategy = "leastUsed",
      off = [],
    }: { readonly strategy?: ProviderPoolStrategy; readonly off?: ReadonlyArray<string> } = {},
  ) =>
    readPool(
      {
        driver: codex,
        memberInstanceIds: members.map((entry) => entry.instanceId),
        strategy,
        autoFailover: true,
        stickyThread: true,
        enabled: true,
      },
      { poolId: ProviderPoolId.make("team"), members },
      Object.fromEntries(
        members.map(({ instanceId }) => [
          instanceId,
          { driver: codex, enabled: !off.includes(instanceId) },
        ]),
      ),
      NOW,
    );
  const quota = (untilMs: number) =>
    ({ kind: "quota", untilMs: NOW + untilMs, errorCount: 0 }) as const;

  it("picks the account the engine would, for each strategy", () => {
    const members = [
      member("first", 0.5, 9_000),
      member("second", 0.2, 8_000),
      member("third", 0.6, 7_000),
      member("spent", 1, 1_000),
    ];
    const next = (strategy: ProviderPoolStrategy, from = members) =>
      read(from, { strategy }).nextId;

    expect(next("priority")).toBe("first");
    expect(next("leastUsed")).toBe("second");
    expect(next("earliestReset")).toBe("third");
    // Whose turn it is stays inside the engine.
    expect(next("roundRobin")).toBeNull();
    expect(next("roundRobin", members.slice(2))).toBe("third");
  });

  it("weighs running turns and leaves model-only windows out", () => {
    expect(
      read([member("busy", 0.2, 1_000, { inFlight: 3 }), member("idle", 0.3, 2_000)]).nextId,
    ).toBe("idle");
    expect(
      read(
        [
          member("scoped", 0.2, 5_000, {
            windows: [
              { kind: "session", usedFraction: 0.2, resetAtMs: NOW + 5_000 },
              { kind: "seven_day_opus", usedFraction: 0.1, resetAtMs: NOW + 100 },
            ],
          }),
          member("sooner", 0.2, 4_000),
        ],
        { strategy: "earliestReset" },
      ).nextId,
    ).toBe("sooner");
  });

  it("keeps a used-up pool open until the provider refuses every account", () => {
    const open = read([
      member("spent", 0.97, 5_000),
      member("refused", 1, 9_000, { cooldown: quota(9_000) }),
    ]);
    expect(open).toMatchObject({ standing: "last", nextId: "spent", backAtMs: null });
    expect(open.members.map(({ standing, backAtMs }) => [standing, backAtMs])).toEqual([
      ["last", NOW + 5_000],
      ["out", NOW + 9_000],
    ]);

    // A refused account comes back once the limit it ran into renews, not at the first reset.
    const shut = read(
      [
        member("weekly", 1, 60_000, {
          windows: [
            { kind: "session", usedFraction: 0.4, resetAtMs: NOW + 1_000 },
            { kind: "weekly", usedFraction: 1, resetAtMs: NOW + 60_000 },
          ],
          cooldown: quota(2_000),
        }),
        member("refused", 1, 9_000, { cooldown: quota(9_000) }),
        member("switched-off", 1, 500),
      ],
      { off: ["switched-off"] },
    );
    expect(shut).toMatchObject({ standing: "out", nextId: null, backAtMs: NOW + 9_000 });
  });
});

describe("resolveChainFirstHopSelection", () => {
  const poolEntries = derivePoolPickerEntries({
    pools: {
      team: {
        driver: codex,
        memberInstanceIds: [ProviderInstanceId.make("codex_team_a")],
        strategy: "priority",
        autoFailover: true,
        stickyThread: true,
        enabled: true,
      },
    },
    instanceEntries: [instanceEntry("codex_team_a"), instanceEntry("codex_team_b")],
  });

  it("resolves a pool hop to its representative instance, never a hidden or later target", () => {
    const selection = resolveChainFirstHopSelection({
      chainId: ProviderFailoverChainId.make("review"),
      hops: [{ poolId: ProviderPoolId.make("team") }],
      enabled: true,
      poolEntries,
      instanceEntries: [instanceEntry("codex_team_a"), instanceEntry("codex_team_b")],
    });
    expect(selection?.instanceId).toBe(ProviderInstanceId.make("codex_team_a"));
    expect(selection?.poolId).toBe(ProviderPoolId.make("team"));
    expect(selection?.chainId).toBe(ProviderFailoverChainId.make("review"));
    expect(selection?.chainHopIndex).toBe(0);
  });

  it("uses the hop model override before provider defaults", () => {
    const withOverride = resolveChainFirstHopSelection({
      chainId: ProviderFailoverChainId.make("review"),
      hops: [{ instanceId: ProviderInstanceId.make("codex_team_a"), model: "gpt-5.5-mini" }],
      enabled: true,
      poolEntries: [],
      instanceEntries: [instanceEntry("codex_team_a")],
    });
    expect(withOverride?.model).toBe("gpt-5.5-mini");
    const withDefault = resolveChainFirstHopSelection({
      chainId: ProviderFailoverChainId.make("review"),
      hops: [{ instanceId: ProviderInstanceId.make("codex_team_a") }],
      enabled: true,
      poolEntries: [],
      instanceEntries: [instanceEntry("codex_team_a")],
    });
    expect(withDefault?.model).toBe(DEFAULT_MODEL_BY_PROVIDER[codex]);
  });

  it("returns null for missing, disabled or unavailable targets and disabled chains", () => {
    const entries = [instanceEntry("codex_team_a")];
    const missing = resolveChainFirstHopSelection({
      chainId: ProviderFailoverChainId.make("review"),
      hops: [{ instanceId: ProviderInstanceId.make("codex_gone") }],
      enabled: true,
      poolEntries: [],
      instanceEntries: entries,
    });
    expect(missing).toBeNull();
    const disabledChain = resolveChainFirstHopSelection({
      chainId: ProviderFailoverChainId.make("review"),
      hops: [{ instanceId: ProviderInstanceId.make("codex_team_a") }],
      enabled: false,
      poolEntries: [],
      instanceEntries: entries,
    });
    expect(disabledChain).toBeNull();
    const disabledInstance = resolveChainFirstHopSelection({
      chainId: ProviderFailoverChainId.make("review"),
      hops: [{ instanceId: ProviderInstanceId.make("codex_team_a") }],
      enabled: true,
      poolEntries: [],
      instanceEntries: [instanceEntry("codex_team_a", { enabled: false })],
    });
    expect(disabledInstance).toBeNull();
  });
});
