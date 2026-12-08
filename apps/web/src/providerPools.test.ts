import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  type ProviderInstanceConfig,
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
  resolvePoolRepresentativeInstance,
  validatePoolId,
} from "./providerPools";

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
