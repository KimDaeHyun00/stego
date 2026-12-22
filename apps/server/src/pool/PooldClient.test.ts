// @effect-diagnostics nodeBuiltinImport:off - this test builds or reuses the real Rust daemon binary.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import { it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { ChildProcessSpawner } from "effect/process";
import { beforeAll, describe, expect } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import { dedupeWithinFile } from "../usage/usageScanCache.ts";
import * as PooldBinary from "./PooldBinary.ts";
import * as PooldClient from "./PooldClient.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../../../..");
const crateManifestPath = NodePath.join(repoRoot, "crates", "pool-core", "Cargo.toml");
const executableName =
  HostProcess.Platform.defaultValue() === "win32" ? "stego-poold.exe" : "stego-poold";
// The crates workspace shares one target directory at its root.
const debugBinaryPath = NodePath.join(repoRoot, "crates", "target", "debug", executableName);
const releaseBinaryPath = NodePath.join(repoRoot, "crates", "target", "release", executableName);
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

const CLAUDE_FIXTURE_LINE = JSON.stringify({
  type: "assistant",
  timestamp: "2026-08-01T10:00:00.000Z",
  sessionId: "claude-basic-session",
  requestId: "req_basic",
  cwd: "/workspaces/fixture-project",
  uuid: "uuid-msg_basic",
  message: {
    id: "msg_basic",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: "fixture response" }],
    stop_reason: null,
    usage: {
      input_tokens: 123,
      cache_read_input_tokens: 456,
      cache_creation_input_tokens: 78,
      output_tokens: 42,
      cache_creation: { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 48 },
    },
    model: "claude-sonnet-4-6",
  },
  costUSD: 0.0123,
});

const scanFixtureDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "stego-poold-scan-test-"));
const claudeFixturePath = NodePath.join(scanFixtureDir, "session.jsonl");
NodeFS.writeFileSync(claudeFixturePath, `${CLAUDE_FIXTURE_LINE}\n`);
const duplicateFixturePath = NodePath.join(scanFixtureDir, "duplicates.jsonl");
NodeFS.writeFileSync(duplicateFixturePath, `${CLAUDE_FIXTURE_LINE}\n${CLAUDE_FIXTURE_LINE}\n`);

const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
};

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
  it("decodes every optional compact scan-cache row field", () => {
    const decoded = PooldClient.decodeScanCacheRecordRows(
      [[42, 0, 0, 1, 2, 3, 4, 5, "key", 1, 2, 15, 1, 6, 7, "turn"]],
      ["model", "rate-model"],
      ["session"],
      "codex",
    );
    expect(decoded).toEqual([
      {
        provider: "codex",
        timestampMs: 42,
        model: "model",
        rateModel: "rate-model",
        sessionId: "session",
        totals: {
          uncachedInputTokens: 1,
          cachedInputTokens: 2,
          cacheCreationTokens: 3,
          outputTokens: 4,
          reasoningTokens: 5,
        },
        cacheCreation1hTokens: 6,
        reportedCostUsd: 1,
        speed: "ultrafast",
        modelCalls: 7,
        unresolvedServiceTierTurnId: "turn",
        dedupeKey: "key",
      },
    ]);
  });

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

  it.live("advertises pool and scan capabilities", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      const capabilities = yield* client.capabilities;
      expect(capabilities).toContain("pool");
      expect(capabilities).toContain("scan");
      expect(capabilities).toContain("scan-cache");
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("scanFile returns the production scan document for a transcript", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      const scan = yield* client.scanFile({ path: claudeFixturePath, provider: "claude" });
      expect(scan.schema).toBe("stego-transcript-scan/v1");
      expect(scan.provider).toBe("claude");
      expect(scan.path).toBe(claudeFixturePath);
      expect(scan.responseMode).toBe("full");
      expect(scan.resumed).toBe(false);
      expect(scan.inputBytes).toBe(NodeFS.statSync(claudeFixturePath).size);
      expect(scan.records).toHaveLength(1);
      const record = scan.records?.[0];
      expect(record).toMatchObject({
        provider: "claude",
        timestampMs: Date.parse("2026-08-01T10:00:00.000Z"),
        model: "claude-sonnet-4-6",
        sessionId: "claude-basic-session",
        totals: {
          uncachedInputTokens: 123,
          cachedInputTokens: 456,
          cacheCreationTokens: 78,
          outputTokens: 42,
          reasoningTokens: 0,
        },
        cacheCreation1hTokens: 48,
        reportedCostUsd: 0.0123,
        speed: "standard",
        dedupeKey: "msg_basic:req_basic",
      });
      expect(scan.tailRecords).toEqual([]);
      expect(scan.malformedRecords).toEqual([]);
      expect(scan.position.resumeOffset).toBe(scan.inputBytes);
      expect(scan.position.guardLength).toBe(Math.min(64, scan.inputBytes));
      expect(typeof scan.position.guardHash).toBe("number");
      expect(scan.scanCacheCommittedRecords).toBeUndefined();
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("scanFile honors summary mode and the scan-cache projection", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      const summary = yield* client.scanFile({
        path: claudeFixturePath,
        provider: "claude",
        responseMode: "summary",
      });
      expect(summary.responseMode).toBe("summary");
      expect(summary.records).toBeUndefined();
      expect(summary.recordCount).toBe(1);
      expect(summary.tailRecordCount).toBe(0);
      expect(summary.malformedRecordCount).toBe(0);
      expect(summary.scanCacheCommittedRecordCount).toBeUndefined();

      const projected = yield* client.scanFile({
        path: claudeFixturePath,
        provider: "claude",
        includeScanCache: true,
      });
      expect(projected.scanCacheCommittedRecords).toHaveLength(1);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("scanCache mode preserves the canonical committed and tail records byte-for-byte", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      const full = yield* client.scanFile({ path: duplicateFixturePath, provider: "claude" });
      const compact = yield* client.scanFile({
        path: duplicateFixturePath,
        provider: "claude",
        responseMode: "scanCache",
      });
      expect(compact.responseMode).toBe("scanCache");
      expect(compact.records).toBeUndefined();
      expect(compact.tailRecords).toBeUndefined();
      expect(compact.recordCount).toBe(2);
      expect(compact.scanCacheCommittedRecordCount).toBe(1);
      const projection = compact.scanCacheProjection;
      expect(projection).toBeDefined();
      if (projection === undefined) return;
      const committed = PooldClient.decodeScanCacheRecordRows(
        projection.committedRecords,
        projection.models,
        projection.sessions,
        "claude",
      );
      const tail = PooldClient.decodeScanCacheRecordRows(
        projection.tailRecords,
        projection.models,
        projection.sessions,
        "claude",
      );
      expect(committed).not.toBeNull();
      expect(tail).not.toBeNull();
      const expectedCommitted = dedupeWithinFile(
        (full.records ?? []) as Parameters<typeof dedupeWithinFile>[0],
      );
      expect(canonicalJson(committed)).toBe(canonicalJson(expectedCommitted));
      expect(canonicalJson(tail)).toBe(canonicalJson(full.tailRecords ?? []));
      expect(compact.malformedRecords).toEqual(full.malformedRecords);
      expect(compact.position).toEqual(full.position);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("scanFile surfaces a missing file as a typed daemon error", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      const error = yield* client
        .scanFile({ path: NodePath.join(scanFixtureDir, "missing.jsonl"), provider: "claude" })
        .pipe(Effect.flip);
      expect(error._tag).toBe("PooldDaemonError");
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("scanBatch preserves input order with per-file error entries", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      const missing = NodePath.join(scanFixtureDir, "missing.jsonl");
      const batch = yield* client.scanBatch({
        paths: [claudeFixturePath, missing, claudeFixturePath],
        provider: "claude",
      });
      expect(batch.results).toHaveLength(3);
      expect(batch.results.map((result) => result.path)).toEqual([
        claudeFixturePath,
        missing,
        claudeFixturePath,
      ]);
      const [first, second, third] = batch.results;
      expect(first?.status).toBe("ok");
      expect(second?.status).toBe("error");
      expect(third?.status).toBe("ok");
      if (first?.status === "ok" && third?.status === "ok") {
        // Duplicate paths are scanned once per occurrence.
        expect(first.scan.records).toHaveLength(1);
        expect(third.scan.records).toHaveLength(1);
      }
      if (second?.status === "error") {
        expect(second.message).toContain("missing.jsonl");
      }
      expect(batch.scannedFiles).toBe(2);
      expect(batch.failedFiles).toBe(1);
      expect(batch.totalBytes).toBe(2 * NodeFS.statSync(claudeFixturePath).size);
      expect(batch.parallelism).toBeGreaterThan(0);
      expect(batch.scanMs).toBeGreaterThanOrEqual(0);
      expect(batch.wallMs).toBeGreaterThanOrEqual(batch.scanMs);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("scanBatch accepts an empty path list", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      const batch = yield* client.scanBatch({ paths: [], provider: "claude" });
      expect(batch.results).toEqual([]);
      expect(batch.scannedFiles).toBe(0);
      expect(batch.failedFiles).toBe(0);
      expect(batch.parallelism).toBe(0);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("pool commands still answer after scan commands in one session", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      yield* client.scanFile({ path: claudeFixturePath, provider: "claude" });
      yield* client.configure([pool], [accountA, accountB]);
      const selection = yield* client.select("pool-1", "thread-after-scan");
      expect(selection.accountId).toBe("account-a");
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("re-selects without pinning affinity when stickyThread is false", () =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const client = yield* PooldClient.PooldClient;
      yield* client.configure([{ ...pool, stickyThread: false }], [accountA, accountB]);
      yield* client.reportUsage({
        accountId: "account-a",
        windows: [{ kind: "fiveHour", usedFraction: 0.1 }],
        observedAtMs: nowMs,
      });
      yield* client.reportUsage({
        accountId: "account-b",
        windows: [{ kind: "fiveHour", usedFraction: 0.6 }],
        observedAtMs: nowMs,
      });

      const first = yield* client.select("pool-1", "thread-non-sticky");
      expect(first.accountId).toBe("account-a");
      expect(first.reason).toBe("policy");

      yield* client.reportUsage({
        accountId: "account-a",
        windows: [{ kind: "fiveHour", usedFraction: 0.8 }],
        observedAtMs: nowMs + 1_000,
      });
      yield* client.reportUsage({
        accountId: "account-b",
        windows: [{ kind: "fiveHour", usedFraction: 0.1 }],
        observedAtMs: nowMs + 1_000,
      });

      const second = yield* client.select("pool-1", "thread-non-sticky");
      expect(second.accountId).toBe("account-b");
      expect(second.reason).toBe("policy");

      const exported = yield* client.exportState();
      expect(
        exported.affinity.find((entry) => entry.threadId === "thread-non-sticky"),
      ).toBeUndefined();

      const snapshot = yield* client.snapshot("pool-1");
      expect(snapshot.pool.stickyThread).toBe(false);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("spreads concurrent turns across accounts via acquireTurn/releaseTurn", () =>
    Effect.gen(function* () {
      const client = yield* PooldClient.PooldClient;
      const accountC: PooldClient.PoolAccountInput = {
        id: "account-c",
        provider: "claude",
        enabled: true,
        priority: 3,
      };
      yield* client.configure(
        [{ ...pool, accounts: ["account-a", "account-b", "account-c"] }],
        [accountA, accountB, accountC],
      );

      const s1 = yield* client.select("pool-1", "swarm-1");
      yield* client.acquireTurn(s1.accountId, "swarm-1");
      const s2 = yield* client.select("pool-1", "swarm-2");
      yield* client.acquireTurn(s2.accountId, "swarm-2");
      const s3 = yield* client.select("pool-1", "swarm-3");
      yield* client.acquireTurn(s3.accountId, "swarm-3");

      expect([s1.accountId, s2.accountId, s3.accountId].sort()).toEqual([
        "account-a",
        "account-b",
        "account-c",
      ]);

      const during = yield* client.snapshot("pool-1");
      expect(during.accounts["account-a"]?.inFlight).toBe(1);
      expect(during.accounts["account-b"]?.inFlight).toBe(1);
      expect(during.accounts["account-c"]?.inFlight).toBe(1);

      yield* client.releaseTurn("swarm-2");
      const afterRelease = yield* client.snapshot("pool-1");
      expect(afterRelease.accounts[s2.accountId]?.inFlight).toBe(0);

      const s4 = yield* client.select("pool-1", "swarm-4");
      expect(s4.accountId).toBe(s2.accountId);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.live("isolates model-scoped windows when model is supplied to select", () =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const client = yield* PooldClient.PooldClient;
      yield* client.configure([pool], [accountA, accountB]);
      yield* client.reportUsage({
        accountId: "account-a",
        windows: [
          { kind: "fiveHour", usedFraction: 0.1 },
          { kind: "seven_day_opus", usedFraction: 1.0 },
          { kind: "seven_day_sonnet", usedFraction: 0.1 },
        ],
        observedAtMs: nowMs,
      });
      yield* client.reportUsage({
        accountId: "account-b",
        windows: [
          { kind: "fiveHour", usedFraction: 0.2 },
          { kind: "seven_day_opus", usedFraction: 0.2 },
          { kind: "seven_day_sonnet", usedFraction: 0.99 },
        ],
        observedAtMs: nowMs,
      });

      const opus = yield* client.select("pool-1", "thread-opus", "claude-opus-4-6");
      expect(opus.accountId).toBe("account-b");

      const sonnet = yield* client.select("pool-1", "thread-sonnet", "claude-sonnet-4-6");
      expect(sonnet.accountId).toBe("account-a");

      const generic = yield* client.select("pool-1", "thread-generic");
      expect(generic.accountId).toBe("account-a");
    }).pipe(Effect.provide(makeLayer())),
  );
});
