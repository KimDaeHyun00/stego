// @effect-diagnostics nodeBuiltinImport:off - this test builds or reuses the real Rust daemon binary.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@stego-dev/contracts";
import { it, assert } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { beforeAll, describe } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ServerSettingsModule from "../serverSettings.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PoolService from "./PoolService.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const binaryExistsAtTestStart = ["debug", "release"].some((profile) =>
  ["stego-poold.exe", "stego-poold"].some(
    (name) =>
      NodeFS.existsSync(NodePath.join(repoRoot, "crates", "target", profile, name)) ||
      NodeFS.existsSync(NodePath.join(repoRoot, "crates", "pool-core", "target", profile, name)),
  ),
);
const cargoAvailable =
  NodeChildProcess.spawnSync("cargo", ["--version"], { stdio: "ignore" }).status === 0;

beforeAll(() => {
  if (binaryExistsAtTestStart || !cargoAvailable) return;
  const built = NodeChildProcess.spawnSync(
    "cargo",
    [
      "build",
      "--locked",
      "--manifest-path",
      NodePath.join(repoRoot, "crates", "pool-core", "Cargo.toml"),
    ],
    { stdio: "inherit" },
  );
  if (built.status !== 0) {
    throw new Error("failed to build the pool daemon test binary");
  }
});

const claude = ProviderDriverKind.make("claudeAgent");
const instanceDefault = ProviderInstanceId.make("claudeAgent");
const instanceWork = ProviderInstanceId.make("claudeAgent_work");
const poolId = ProviderPoolId.make("claude-team");

const poolConfig = (memberInstanceIds: ReadonlyArray<ProviderInstanceId>) => ({
  driver: claude,
  memberInstanceIds,
  strategy: "priority" as const,
  autoFailover: true,
  stickyThread: true,
  enabled: true,
});

const baseSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerInstances: {
    [instanceWork]: { driver: claude, config: {} },
  },
  providerPools: {
    [poolId]: poolConfig([instanceDefault, instanceWork]),
  },
};

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-pool-service-test-",
});

const layerPoolService = (
  settings: typeof baseSettings = baseSettings,
  getProviders: Effect.Effect<ReadonlyArray<ServerProvider>> = Effect.succeed([]),
  options: PoolService.PoolServiceOptions = { enableBackgroundProber: false },
  registryOverrides: Partial<ProviderRegistry.ProviderRegistry["Service"]> = {},
) =>
  PoolService.layer(options).pipe(
    Layer.provideMerge(ServerSettingsModule.layerTest(settings as never)),
    Layer.provideMerge(
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders, ...registryOverrides }),
    ),
    Layer.provideMerge(layerServerConfig),
    Layer.provideMerge(NodeServices.layer),
  );

describe("deriveDaemonConfig", () => {
  it.effect(
    "keeps configured instances and the driver's default instance, ordered by membership",
    () =>
      Effect.sync(() => {
        const derived = PoolService.deriveDaemonConfig(baseSettings);
        assert.equal(derived.pools.length, 1);
        assert.deepEqual(derived.pools[0]?.accounts, [instanceDefault, instanceWork]);
        assert.deepEqual(derived.dropped, []);
        const defaultAccount = derived.accounts.find((account) => account.id === instanceDefault);
        const workAccount = derived.accounts.find((account) => account.id === instanceWork);
        // The default instance of claudeAgent is enabled out of the box; priority follows member order.
        assert.equal(defaultAccount?.enabled, true);
        assert.equal(defaultAccount?.priority, 0);
        assert.equal(workAccount?.priority, 1);
        assert.equal(derived.pools[0]?.policy, "priority");
        assert.equal(derived.pools[0]?.stickyThread, true);
      }),
  );

  it.effect("forwards stickyThread: false to daemon config", () =>
    Effect.sync(() => {
      const derived = PoolService.deriveDaemonConfig({
        ...baseSettings,
        providerPools: {
          [poolId]: { ...poolConfig([instanceDefault, instanceWork]), stickyThread: false },
        },
      });
      assert.equal(derived.pools[0]?.stickyThread, false);
    }),
  );

  it.effect("drops members that are unknown or of another driver, and skips disabled pools", () =>
    Effect.sync(() => {
      const derived = PoolService.deriveDaemonConfig({
        ...baseSettings,
        providerInstances: {
          [instanceWork]: { driver: claude, config: {} },
          [ProviderInstanceId.make("codex_personal")]: {
            driver: ProviderDriverKind.make("codex"),
            config: {},
          },
        },
        providerPools: {
          [poolId]: poolConfig([
            instanceDefault,
            ProviderInstanceId.make("codex_personal"),
            ProviderInstanceId.make("claudeAgent_ghost"),
          ]),
          [ProviderPoolId.make("off-pool")]: { ...poolConfig([instanceWork]), enabled: false },
        },
      });
      // Only the driver's default instance survives; the cross-driver and ghost members drop out.
      assert.deepEqual(derived.pools[0]?.accounts, [instanceDefault]);
      assert.equal(derived.dropped.length, 2);
      assert.equal(derived.pools.length, 1);
    }),
  );
});

describe("background prober planning and backoff", () => {
  it.effect("deduplicates enabled members sharing a home directory and skips WSL UNC paths", () =>
    Effect.sync(() => {
      const dupDefault = ProviderInstanceId.make("claudeAgent_dup_default");
      const workAlias = ProviderInstanceId.make("claudeAgent_work_alias");
      const wslInstance = ProviderInstanceId.make("claudeAgent_wsl");
      const disabledInstance = ProviderInstanceId.make("claudeAgent_disabled");

      const targets = PoolService.planBackgroundProbeTargets({
        providerInstances: {
          [dupDefault]: { driver: claude, config: {} },
          [instanceWork]: {
            driver: claude,
            config: { claudeConfigDir: "C:\\Users\\Dev\\.claude-work\\" },
          },
          [workAlias]: {
            driver: claude,
            config: { env: { CLAUDE_CONFIG_DIR: "c:/users/dev/.claude-work" } },
          },
          [wslInstance]: {
            driver: claude,
            config: { claudeConfigDir: "\\\\wsl.localhost\\Ubuntu\\home\\dev\\.claude" },
          },
          [disabledInstance]: {
            driver: claude,
            enabled: false,
            config: { claudeConfigDir: "C:\\Users\\Dev\\.claude-disabled" },
          },
        },
        providerPools: {
          [poolId]: poolConfig([
            instanceDefault,
            dupDefault,
            instanceWork,
            workAlias,
            wslInstance,
            disabledInstance,
          ]),
        },
      });

      assert.deepEqual(targets, [instanceDefault, instanceWork]);
      assert.isTrue(PoolService.isWslUncPath("\\\\wsl$\\Ubuntu\\home\\dev\\.claude"));
      assert.isTrue(PoolService.isWslUncPath("\\\\wsl.localhost\\Ubuntu\\home\\dev\\.codex"));
      assert.isFalse(PoolService.isWslUncPath("C:\\Users\\dev\\.claude"));
    }),
  );

  it.effect("computes adaptive interval and exponential failure backoff capped at 30 minutes", () =>
    Effect.sync(() => {
      const fiveMin = 5 * 60_000;
      const oneMin = 60_000;
      const thirtyMin = 30 * 60_000;

      assert.equal(
        PoolService.computeNextProbeDelayMs({
          baseIntervalMs: fiveMin,
          highPressure: false,
          cooldownSoon: false,
          consecutiveFailures: 0,
        }),
        fiveMin,
      );
      assert.equal(
        PoolService.computeNextProbeDelayMs({
          baseIntervalMs: fiveMin,
          highPressure: true,
          cooldownSoon: false,
          consecutiveFailures: 0,
        }),
        oneMin,
      );
      assert.equal(
        PoolService.computeNextProbeDelayMs({
          baseIntervalMs: fiveMin,
          highPressure: false,
          cooldownSoon: true,
          consecutiveFailures: 0,
        }),
        oneMin,
      );
      assert.equal(
        PoolService.computeNextProbeDelayMs({
          baseIntervalMs: fiveMin,
          highPressure: true,
          cooldownSoon: true,
          consecutiveFailures: 1,
        }),
        10 * 60_000,
      );
      assert.equal(
        PoolService.computeNextProbeDelayMs({
          baseIntervalMs: fiveMin,
          highPressure: false,
          cooldownSoon: false,
          consecutiveFailures: 5,
        }),
        thirtyMin,
      );
    }),
  );
});

describe.skipIf(!binaryExistsAtTestStart && !cargoAvailable)(
  "PoolService with the real daemon",
  () => {
    it.live("resolves a member and sticks a thread to it", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const pools = yield* PoolService.PoolService;
          const first = yield* pools.resolveInstance({ poolId, threadId: "thread-1" });
          assert.isTrue(first.instanceId === instanceDefault || first.instanceId === instanceWork);
          const again = yield* pools.resolveInstance({ poolId, threadId: "thread-1" });
          assert.equal(again.instanceId, first.instanceId);
          assert.equal(again.reason, "affinity");
          const states = yield* pools.listPoolStates;
          const pool = states.pools.find((state) => state.poolId === poolId);
          assert.isDefined(pool);
          assert.equal(pool?.members.length, 2);
        }).pipe(Effect.provide(layerPoolService())),
      ),
    );

    it.live("passes over a member only while its whole account is used up", () => {
      const full = (id: string, resetsAt?: string): ServerProviderUsageWindow => ({
        id,
        kind: "weekly",
        label: id,
        usedPercent: 100,
        ...(resetsAt === undefined ? {} : { resetsAt }),
      });
      const planWithRoom = { ...full("seven_day"), usedPercent: 50 };
      // Priority order prefers instanceDefault, so a pick of instanceWork passed over it.
      const cases = [
        { limit: "plan window", windows: [full("seven_day")], picked: instanceWork },
        {
          limit: "plan window that has reset",
          windows: [full("seven_day", "2020-01-01T00:00:00.000Z")],
          picked: instanceDefault,
        },
        {
          limit: "spend cap beside a plan window",
          windows: [planWithRoom, full("monthly_spend")],
          picked: instanceDefault,
        },
        {
          limit: "spend cap without a plan window",
          windows: [full("monthly_spend")],
          picked: instanceWork,
        },
        {
          limit: "windows of some models",
          windows: ["seven_day_fable", "gemini-5h", "3p-5h", "go_weekly", "apiPercentUsed"].map(
            (id) => full(id),
          ),
          picked: instanceDefault,
        },
      ];
      let windows: ReadonlyArray<ServerProviderUsageWindow> = [];
      const getProviders = Effect.sync(() => [
        {
          instanceId: instanceDefault,
          driver: claude,
          usageLimits: { checkedAt: "2026-12-17T00:00:00.000Z", windows },
        } as ServerProvider,
      ]);
      return Effect.scoped(
        Effect.gen(function* () {
          const pools = yield* PoolService.PoolService;
          for (const entry of cases) {
            windows = entry.windows;
            const { instanceId } = yield* pools.resolveInstance({ poolId, threadId: entry.limit });
            assert.equal(instanceId, entry.picked, entry.limit);
          }
        }).pipe(Effect.provide(layerPoolService(baseSettings, getProviders))),
      );
    });

    it.live("tells once how full the account was that a thread was moved off", () => {
      const session = { id: "five_hour", kind: "session", label: "5h", usedPercent: 10 } as const;
      let windows: ReadonlyArray<ServerProviderUsageWindow> = [session];
      const getProviders = Effect.sync(() => [
        {
          instanceId: instanceDefault,
          driver: claude,
          usageLimits: { checkedAt: "2026-12-17T00:00:00.000Z", windows },
        } as ServerProvider,
      ]);
      const turn = { poolId, threadId: "thread-moving" };
      return Effect.scoped(
        Effect.gen(function* () {
          const pools = yield* PoolService.PoolService;
          assert.equal((yield* pools.resolveInstance(turn)).instanceId, instanceDefault);
          windows = [{ ...session, usedPercent: 97 }];
          assert.equal((yield* pools.resolveInstance(turn)).instanceId, instanceWork);
          assert.equal(yield* pools.takeLeftUsedPercent!(turn), 97);
          assert.isUndefined(yield* pools.takeLeftUsedPercent!(turn));
        }).pipe(Effect.provide(layerPoolService(baseSettings, getProviders))),
      );
    });

    it.live("fails with ProviderPoolError for an unknown pool", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const pools = yield* PoolService.PoolService;
          const error = yield* pools
            .resolveInstance({ poolId: ProviderPoolId.make("nope"), threadId: "thread-1" })
            .pipe(Effect.flip);
          assert.equal(error._tag, "ProviderPoolError");
        }).pipe(Effect.provide(layerPoolService())),
      ),
    );

    it.live(
      "cools a reported member down so the other member serves, then exhausts a one-member pool",
      () =>
        Effect.gen(function* () {
          const soloSettings = {
            ...baseSettings,
            providerPools: {
              [poolId]: poolConfig([instanceWork]),
            },
          };
          yield* Effect.scoped(
            Effect.gen(function* () {
              const pools = yield* PoolService.PoolService;
              const first = yield* pools.resolveInstance({ poolId, threadId: "thread-hot" });
              assert.equal(first.instanceId, instanceWork);
              const nowMs = yield* Clock.currentTimeMillis;
              yield* pools.reportUsageLimit({
                instanceId: instanceWork,
                resetAtMs: nowMs + 3_600_000,
              });
              const exhausted = yield* pools
                .resolveInstance({ poolId, threadId: "thread-cold" })
                .pipe(Effect.flip);
              assert.equal(exhausted._tag, "PoolExhausted");
            }),
          ).pipe(Effect.provide(layerPoolService(soloSettings)));
        }),
    );

    it.live("rests an account that names no reset for an hour, or until it answers", () =>
      Effect.scoped(
        Effect.gen(function* () {
          const pools = yield* PoolService.PoolService;
          const turn = { poolId, threadId: "thread-refused" };
          const account = { instanceId: instanceWork };
          const hour = Duration.toMillis(Duration.hours(1));
          yield* pools.resolveInstance(turn);
          const nowMs = yield* Clock.currentTimeMillis;
          yield* pools.reportUsageLimit(account);
          // Recovery reports the same refusal again and takes it for a limit of a minute.
          yield* pools.reportRpmLimit(account);
          const resting = yield* pools.resolveInstance(turn).pipe(Effect.flip);
          assert(resting._tag === "PoolExhausted");
          assert.isAtLeast(resting.nextAvailableAtMs ?? 0, nowMs + hour);
          assert.isBelow(resting.nextAvailableAtMs ?? 0, nowMs + 2 * hour);

          // A turn that was running there when another was refused.
          yield* pools.reportSuccess(account);
          assert.equal((yield* pools.resolveInstance(turn)).instanceId, instanceWork);

          // A reset the provider told outlasts such an answer.
          yield* pools.reportUsageLimit({ ...account, resetAtMs: nowMs + hour });
          yield* pools.reportSuccess(account);
          assert.equal(
            (yield* pools.resolveInstance(turn).pipe(Effect.flip))._tag,
            "PoolExhausted",
          );
        }).pipe(
          Effect.provide(
            layerPoolService({
              ...baseSettings,
              providerPools: { [poolId]: poolConfig([instanceWork]) },
            }),
          ),
        ),
      ),
    );

    it.live(
      "finds another account while a whole pool rests, unless the user keeps it there",
      () => {
        const codex = ProviderDriverKind.make("codex");
        const account = (id: string, driver: ProviderDriverKind, usedPercent: number) =>
          ({
            instanceId: ProviderInstanceId.make(id),
            driver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated", email: `${id}@example.com` },
            models: [{ slug: `${driver}-model`, name: "Model", isDefault: true }],
            usageLimits: {
              checkedAt: "2026-12-17T00:00:00.000Z",
              windows: [{ id: "primary", kind: "session", label: "5h", usedPercent }],
            },
          }) as unknown as ServerProvider;
        const getProviders = Effect.succeed([
          account(instanceDefault, claude, 10),
          account(instanceWork, claude, 10),
          account("codex", codex, 40),
          account("codex_rests", codex, 0),
        ]);
        const settings = {
          ...baseSettings,
          providerInstances: {
            ...baseSettings.providerInstances,
            [ProviderInstanceId.make("codex_rests")]: { driver: codex, config: {} },
          },
          providerPools: {
            ...baseSettings.providerPools,
            [ProviderPoolId.make("codex-team")]: {
              ...poolConfig([ProviderInstanceId.make("codex_rests")]),
              driver: codex,
            },
          },
        };
        const pool = settings.providerPools[poolId]!;
        const chain = { enabled: true, returnToPreferred: false, hops: [{ poolId }] };
        const selection = { instanceId: instanceDefault, model: "claudeAgent-model", poolId };
        return Effect.forEach(
          [
            [{}, ProviderInstanceId.make("codex")],
            [{ fallbackToAvailableAccounts: false }, undefined],
            [{ providerPools: { [poolId]: { ...pool, autoFailover: false } } }, undefined],
            [{ providerFailoverChains: { chain } }, undefined],
          ] as const,
          ([overrides, otherAccount]) =>
            Effect.gen(function* () {
              const pools = yield* PoolService.PoolService;
              yield* pools.resolveInstance({ poolId, threadId: "thread-refused" });
              const nowMs = yield* Clock.currentTimeMillis;
              yield* pools.reportUsageLimit({
                instanceId: instanceDefault,
                resetAtMs: nowMs + 3_600_000,
              });
              yield* pools.reportUsageLimit({
                instanceId: instanceWork,
                resetAtMs: nowMs + 1_800_000,
              });
              yield* pools.reportUsageLimit({ instanceId: ProviderInstanceId.make("codex_rests") });
              const resting = yield* pools.resolveWhileResting!({
                selection,
                projectId: null,
                current: selection,
              });
              assert.equal(resting?.firstBack, instanceWork);
              assert.equal(resting?.otherAccount?.instanceId, otherAccount);
            }).pipe(
              Effect.provide(
                layerPoolService({ ...settings, ...overrides } as never, getProviders),
              ),
              Effect.scoped,
            ),
          { discard: true },
        );
      },
    );

    it.live("rehydrates cooldown memory from the persisted state file", () =>
      Effect.gen(function* () {
        const soloSettings = {
          ...baseSettings,
          providerPools: {
            [poolId]: poolConfig([instanceWork]),
          },
        };
        yield* Effect.scoped(
          Effect.gen(function* () {
            const pools = yield* PoolService.PoolService;
            const fs = yield* FileSystem.FileSystem;
            const config = yield* ServerConfig.ServerConfig;
            const nowMs = yield* Clock.currentTimeMillis;
            // The solo-member pool resolves thread-cold unless the restore lands; a
            // successful restore cools the one member and selection exhausts.
            yield* fs.makeDirectory(config.stateDir, { recursive: true });
            yield* fs.writeFileString(
              `${config.stateDir}/${PoolService.POOL_STATE_FILE_NAME}`,
              JSON.stringify({
                version: 1,
                exportedAtMs: nowMs,
                cooldowns: [
                  {
                    accountId: instanceWork,
                    kind: "quota",
                    untilMs: nowMs + 3_600_000,
                    errorCount: 0,
                  },
                ],
                affinity: [],
              }),
            );
            const exhausted = yield* pools
              .resolveInstance({ poolId, threadId: "thread-cold" })
              .pipe(Effect.flip);
            assert.equal(exhausted._tag, "PoolExhausted");
          }).pipe(Effect.provide(layerPoolService(soloSettings))),
        );
      }),
    );

    it.live("re-selects per turn when stickyThread is false", () => {
      let defaultUsed = 10;
      let workUsed = 60;
      const sessionWindow = (usedPercent: number): ServerProviderUsageWindow => ({
        id: "five_hour",
        kind: "session",
        label: "5h",
        usedPercent,
      });
      const makeProvider = (
        instanceId: ProviderInstanceId,
        windows: ReadonlyArray<ServerProviderUsageWindow>,
      ): ServerProvider =>
        ({
          instanceId,
          driver: claude,
          usageLimits: {
            checkedAt: "2026-12-17T00:00:00.000Z",
            windows,
          },
        }) as unknown as ServerProvider;
      const getProviders = Effect.sync(() => [
        makeProvider(instanceDefault, [sessionWindow(defaultUsed)]),
        makeProvider(instanceWork, [sessionWindow(workUsed)]),
      ]);
      const nonStickySettings = {
        ...baseSettings,
        providerPools: {
          [poolId]: {
            ...poolConfig([instanceDefault, instanceWork]),
            strategy: "leastUsed" as const,
            stickyThread: false,
          },
        },
      };
      return Effect.scoped(
        Effect.gen(function* () {
          const pools = yield* PoolService.PoolService;
          const first = yield* pools.resolveInstance({ poolId, threadId: "thread-floating" });
          assert.equal(first.instanceId, instanceDefault);
          assert.equal(first.reason, "policy");

          defaultUsed = 80;
          workUsed = 15;
          const second = yield* pools.resolveInstance({ poolId, threadId: "thread-floating" });
          assert.equal(second.instanceId, instanceWork);
          assert.equal(second.reason, "policy");
        }).pipe(Effect.provide(layerPoolService(nonStickySettings as never, getProviders))),
      );
    });

    it.live(
      "spreads concurrent turns across members via acquireTurn/releaseTurn and surfaces inFlight",
      () => {
        const instanceThird = ProviderInstanceId.make("claudeAgent_third");
        const threeMemberSettings = {
          ...baseSettings,
          providerInstances: {
            [instanceWork]: { driver: claude, config: {} },
            [instanceThird]: { driver: claude, config: {} },
          },
          providerPools: {
            [poolId]: {
              ...poolConfig([instanceDefault, instanceWork, instanceThird]),
              strategy: "leastUsed" as const,
            },
          },
        };
        return Effect.scoped(
          Effect.gen(function* () {
            const pools = yield* PoolService.PoolService;
            const s1 = yield* pools.resolveInstance({ poolId, threadId: "wave-1" });
            yield* pools.acquireTurn!({ instanceId: s1.instanceId, threadId: "wave-1" });
            const s2 = yield* pools.resolveInstance({ poolId, threadId: "wave-2" });
            yield* pools.acquireTurn!({ instanceId: s2.instanceId, threadId: "wave-2" });
            const s3 = yield* pools.resolveInstance({ poolId, threadId: "wave-3" });
            yield* pools.acquireTurn!({ instanceId: s3.instanceId, threadId: "wave-3" });

            assert.deepEqual(
              [s1.instanceId, s2.instanceId, s3.instanceId].sort(),
              [instanceDefault, instanceWork, instanceThird].sort(),
            );

            const duringStates = yield* pools.listPoolStates;
            const duringMembers = duringStates.pools[0]?.members ?? [];
            assert.equal(duringMembers.length, 3);
            for (const member of duringMembers) {
              assert.equal(member.inFlight, 1);
            }

            yield* pools.releaseTurn!({ threadId: "wave-2" });
            const afterStates = yield* pools.listPoolStates;
            const releasedMember = afterStates.pools[0]?.members.find(
              (member) => member.instanceId === s2.instanceId,
            );
            assert.equal(releasedMember?.inFlight, 0);

            const s4 = yield* pools.resolveInstance({ poolId, threadId: "wave-4" });
            assert.equal(s4.instanceId, s2.instanceId);
          }).pipe(Effect.provide(layerPoolService(threeMemberSettings as never))),
        );
      },
    );

    it.live("routes per model when model-scoped windows are saturated on one account", () => {
      const makeWindow = (
        id: string,
        kind: ServerProviderUsageWindow["kind"],
        label: string,
        usedPercent: number,
      ): ServerProviderUsageWindow => ({ id, kind, label, usedPercent });
      const makeProvider = (
        instanceId: ProviderInstanceId,
        windows: ReadonlyArray<ServerProviderUsageWindow>,
      ): ServerProvider =>
        ({
          instanceId,
          driver: claude,
          usageLimits: {
            checkedAt: "2026-12-17T00:00:00.000Z",
            windows,
          },
        }) as unknown as ServerProvider;
      const getProviders = Effect.succeed<ReadonlyArray<ServerProvider>>([
        makeProvider(instanceDefault, [
          makeWindow("five_hour", "session", "5h", 10),
          makeWindow("seven_day_opus", "weekly", "Opus", 100),
          makeWindow("seven_day_sonnet", "weekly", "Sonnet", 10),
        ]),
        makeProvider(instanceWork, [
          makeWindow("five_hour", "session", "5h", 20),
          makeWindow("seven_day_opus", "weekly", "Opus", 20),
          makeWindow("seven_day_sonnet", "weekly", "Sonnet", 100),
        ]),
      ]);
      const leastUsedSettings = {
        ...baseSettings,
        providerPools: {
          [poolId]: {
            ...poolConfig([instanceDefault, instanceWork]),
            strategy: "leastUsed" as const,
          },
        },
      };
      return Effect.scoped(
        Effect.gen(function* () {
          const pools = yield* PoolService.PoolService;
          const opus = yield* pools.resolveInstance({
            poolId,
            threadId: "thread-opus",
            model: "claude-opus-4-6",
          });
          assert.equal(opus.instanceId, instanceWork);

          const sonnet = yield* pools.resolveInstance({
            poolId,
            threadId: "thread-sonnet",
            model: "claude-sonnet-4-6",
          });
          assert.equal(sonnet.instanceId, instanceDefault);
        }).pipe(Effect.provide(layerPoolService(leastUsedSettings as never, getProviders))),
      );
    });

    it.live(
      "background prober deduplicates instances by home directory and skips WSL UNC paths",
      () =>
        Effect.gen(function* () {
          const dupDefault = ProviderInstanceId.make("claudeAgent_dup_default");
          const workAlias = ProviderInstanceId.make("claudeAgent_work_alias");
          const wslInstance = ProviderInstanceId.make("claudeAgent_wsl");
          const probeSettings = {
            ...baseSettings,
            providerInstances: {
              [dupDefault]: { driver: claude, config: {} },
              [instanceWork]: {
                driver: claude,
                config: { claudeConfigDir: "C:\\Users\\Dev\\.claude-work" },
              },
              [workAlias]: {
                driver: claude,
                config: { env: { CLAUDE_CONFIG_DIR: "c:/users/dev/.claude-work/" } },
              },
              [wslInstance]: {
                driver: claude,
                config: { claudeConfigDir: "\\\\wsl$\\Ubuntu\\home\\dev\\.claude" },
              },
            },
            providerPools: {
              [poolId]: poolConfig([
                instanceDefault,
                dupDefault,
                instanceWork,
                workAlias,
                wslInstance,
              ]),
            },
          };
          const probed: Array<ProviderInstanceId> = [];
          const firstCycleDone = yield* Deferred.make<void>();
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* PoolService.PoolService;
              yield* Deferred.await(firstCycleDone).pipe(Effect.timeout(Duration.seconds(5)));
              assert.deepEqual(probed.slice(0, 2), [instanceDefault, instanceWork]);
              assert.isFalse(probed.includes(dupDefault));
              assert.isFalse(probed.includes(workAlias));
              assert.isFalse(probed.includes(wslInstance));
            }).pipe(
              Effect.provide(
                layerPoolService(
                  probeSettings as never,
                  Effect.succeed([]),
                  {
                    enableBackgroundProber: true,
                    probeInterval: Duration.millis(25),
                  },
                  {
                    refreshUsageLimits: (instanceId) =>
                      Effect.gen(function* () {
                        if (instanceId !== undefined) {
                          probed.push(instanceId);
                        }
                        if (probed.length >= 2) {
                          yield* Deferred.succeed(firstCycleDone, undefined);
                        }
                      }),
                  },
                ),
              ),
            ),
          );
        }),
    );
  },
);
