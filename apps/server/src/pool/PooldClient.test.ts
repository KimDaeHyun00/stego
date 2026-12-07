// @effect-diagnostics nodeBuiltinImport:off - this test builds or reuses the real Rust daemon binary.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { ChildProcessSpawner } from "effect/process";
import { beforeAll, describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as PooldBinary from "./PooldBinary.ts";
import * as PooldClient from "./PooldClient.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const crateManifestPath = NodePath.join(repoRoot, "crates", "pool-core", "Cargo.toml");
const executableName =
  HostProcess.Platform.defaultValue() === "win32" ? "stego-poold.exe" : "stego-poold";
const debugBinaryPath = NodePath.join(
  repoRoot,
  "crates",
  "pool-core",
  "target",
  "debug",
  executableName,
);
const releaseBinaryPath = NodePath.join(
  repoRoot,
  "crates",
  "pool-core",
  "target",
  "release",
  executableName,
);
const cargoAvailable =
  NodeChildProcess.spawnSync("cargo", ["--version"], { stdio: "ignore" }).status === 0;
const binaryExistsAtTestStart = [debugBinaryPath, releaseBinaryPath].some((candidate) =>
  NodeFS.existsSync(candidate),
);

// The transport contract is only meaningful against the real daemon. Cargo is
// the documented fallback when a fresh checkout has not built it yet; without
// either, these tests are explicitly skipped rather than replaced by a mock.
beforeAll(() => {
  if ([debugBinaryPath, releaseBinaryPath].some((candidate) => NodeFS.existsSync(candidate))) {
    return;
  }
  if (!cargoAvailable) return;
  const built = NodeChildProcess.spawnSync(
    "cargo",
    ["build", "--locked", "--manifest-path", crateManifestPath],
    { stdio: "inherit" },
  );
  if (built.status !== 0) {
    throw new Error("failed to build the pool daemon test binary");
  }
});

const accountA: PooldClient.PoolAccountInput = {
  id: "account-a",
  provider: "claude",
  enabled: true,
  priority: 1,
};
const accountB: PooldClient.PoolAccountInput = {
  id: "account-b",
  provider: "claude",
  enabled: true,
  priority: 2,
};
const pool: PooldClient.PoolInput = {
  id: "pool-1",
  provider: "claude",
  accounts: ["account-a", "account-b"],
  policy: "leastUsed",
  exhaustionThreshold: 0.95,
};

interface SpawnedDaemonProbe {
  handle?: ChildProcessSpawner.ChildProcessHandle;
}

const makeLayer = (options: PooldClient.PooldClientOptions = {}, probe?: SpawnedDaemonProbe) => {
  const layerSpawner = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return ChildProcessSpawner.make((command) =>
        spawner.spawn(command).pipe(
          Effect.tap((handle) =>
            Effect.sync(() => {
              if (probe !== undefined) {
                probe.handle = handle;
              }
            }),
          ),
        ),
      );
    }),
  ).pipe(Layer.provide(NodeChildProcessSpawner.layer));

  return PooldClient.layer(options).pipe(
    Layer.provideMerge(PooldBinary.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-poold-client-test-" })),
    Layer.provide(layerSpawner),
    Layer.provide(NodeServices.layer),
  );
};

describe.skipIf(!binaryExistsAtTestStart && !cargoAvailable)("PooldClient", () => {
  it.live("round-trips the command surface over NDJSON", () =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const rateLimitedUntilMs = nowMs + 120_000;

      yield* Effect.gen(function* () {
        const client = yield* PooldClient.PooldClient;
        yield* client.configure([pool], [accountA]);
        yield* client.upsertAccount(accountB);
        yield* client.reportUsage({
          accountId: "account-b",
          windows: [{ kind: "fiveHour", usedFraction: 0.2 }],
          observedAtMs: nowMs,
        });
        yield* client.reportSuccess("account-b");
        yield* client.reportRateLimited("account-a", "rpm", rateLimitedUntilMs);

        const first = yield* client.select("pool-1", "thread-1");
        expect(first.accountId).toBe("account-b");
        expect(first.reason).toBe("lastResort");

        const second = yield* client.select("pool-1", "thread-1");
        expect(second.accountId).toBe("account-b");
        expect(second.reason).toBe("affinity");

        yield* client.releaseAffinity("thread-1");
        const snapshot = yield* client.snapshot("pool-1");
        expect(snapshot.pool.id).toBe("pool-1");
        expect(snapshot.accounts["account-a"]?.cooldown?.untilMs).toBe(rateLimitedUntilMs);
        expect(snapshot.accounts["account-b"]?.usage?.windows[0]?.usedFraction).toBe(0.2);

        const snapshots = yield* client.snapshotAll();
        expect(snapshots).toHaveLength(1);
        expect(snapshots[0]?.pool.id).toBe("pool-1");

        const restoredUntilMs = nowMs + 180_000;
        yield* client.restoreState({
          cooldowns: [
            {
              accountId: "account-a",
              kind: "quota",
              untilMs: restoredUntilMs,
              errorCount: 2,
            },
          ],
          affinity: [
            {
              threadId: "thread-restored",
              accountId: "account-a",
              lastUsedAtMs: nowMs,
            },
          ],
        });
        const exported = yield* client.exportState();
        expect(exported.cooldowns).toEqual([
          {
            accountId: "account-a",
            kind: "quota",
            untilMs: restoredUntilMs,
            errorCount: 2,
          },
        ]);
        expect(exported.affinity).toEqual([
          {
            threadId: "thread-restored",
            accountId: "account-a",
            lastUsedAtMs: nowMs,
          },
        ]);

        yield* client.removeAccount("account-b");
        const afterRemove = yield* client.snapshot("pool-1");
        expect(afterRemove.accounts["account-b"]).toBeUndefined();
      }).pipe(Effect.provide(makeLayer()));
    }),
  );

  it.live("maps pool exhaustion to a typed error with the next availability timestamp", () =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const nextAvailableAtMs = nowMs + 90_000;

      yield* Effect.gen(function* () {
        const client = yield* PooldClient.PooldClient;
        yield* client.configure([pool], [accountA, accountB]);
        yield* client.reportRateLimited("account-a", "quota", nextAvailableAtMs);
        yield* client.reportRateLimited("account-b", "quota", nextAvailableAtMs + 30_000);

        const error = yield* client.select("pool-1", "thread-exhausted").pipe(Effect.flip);
        expect(error._tag).toBe("PoolExhausted");
        if (error._tag === "PoolExhausted") {
          expect(error.poolId).toBe("pool-1");
          expect(error.threadId).toBe("thread-exhausted");
          expect(error.nextAvailableAtMs).toBe(nextAvailableAtMs);
        }
      }).pipe(Effect.provide(makeLayer()));
    }),
  );

  it.live("rehydrates volatile pool state after the daemon exits and is respawned", () =>
    Effect.gen(function* () {
      const rehydrateCount = yield* Ref.make(0);
      const spawned: SpawnedDaemonProbe = {};
      const layer = makeLayer(
        {
          rehydrate: (poold) =>
            Effect.gen(function* () {
              yield* Ref.update(rehydrateCount, (count) => count + 1);
              yield* poold.configure([pool], [accountA, accountB]);
            }),
        },
        spawned,
      );

      yield* Effect.gen(function* () {
        const client = yield* PooldClient.PooldClient;
        const first = yield* client.select("pool-1", "thread-restart");
        expect(first.accountId).toBe("account-a");
        expect(yield* Ref.get(rehydrateCount)).toBe(1);

        const firstDaemon = spawned.handle;
        expect(firstDaemon).toBeDefined();
        if (firstDaemon !== undefined) {
          yield* firstDaemon.kill();
          yield* firstDaemon.exitStatus.pipe(Effect.ignore);
        }

        const second = yield* client.select("pool-1", "thread-restart");
        expect(second.accountId).toBe("account-a");
        expect(yield* Ref.get(rehydrateCount)).toBe(2);
        expect(spawned.handle).not.toBe(firstDaemon);
      }).pipe(Effect.provide(layer));
    }),
  );
});
