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
  ["stego-poold.exe", "stego-poold"].some((name) =>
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
) =>
  PoolService.layer().pipe(
    Layer.provideMerge(ServerSettingsModule.layerTest(settings as never)),
    Layer.provideMerge(Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders })),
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
  },
);
