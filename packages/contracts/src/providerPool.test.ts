import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderFailoverChainConfig } from "./providerFailoverChain.ts";
import {
  ProviderPoolConfig,
  ProviderPoolId,
  ProviderPoolMutation,
  ProviderPoolStatesResult,
} from "./providerPool.ts";

const decodePoolConfig = Schema.decodeUnknownEffect(ProviderPoolConfig);
const encodePoolConfig = Schema.encodeUnknownEffect(ProviderPoolConfig);
const decodePoolMutation = Schema.decodeUnknownEffect(ProviderPoolMutation);
const decodePoolStatesResult = Schema.decodeUnknownEffect(ProviderPoolStatesResult);

it.effect("ProviderPoolConfig applies decoding defaults to a minimal config", () =>
  Effect.gen(function* () {
    const parsed = yield* decodePoolConfig({ driver: "claudeAgent" });
    assert.strictEqual(parsed.driver, "claudeAgent");
    assert.deepStrictEqual(parsed.memberInstanceIds, []);
    assert.strictEqual(parsed.strategy, "leastUsed");
    assert.strictEqual(parsed.autoFailover, true);
    assert.strictEqual(parsed.stickyThread, true);
    assert.strictEqual(parsed.enabled, true);
    assert.strictEqual(parsed.exhaustionThreshold, undefined);
  }),
);

it.effect("ProviderPoolConfig round-trips a full config through encode/decode", () =>
  Effect.gen(function* () {
    const decoded = yield* decodePoolConfig({
      driver: "claudeAgent",
      displayName: "Team Claudes",
      accentColor: "#ff0000",
      memberInstanceIds: ["claudeAgent", "claude_work"],
      strategy: "earliestReset",
      autoFailover: false,
      stickyThread: false,
      enabled: true,
      exhaustionThreshold: 0.9,
    });
    assert.deepStrictEqual(decoded.memberInstanceIds, [
      ProviderInstanceId.make("claudeAgent"),
      ProviderInstanceId.make("claude_work"),
    ]);
    const encoded = yield* encodePoolConfig(decoded);
    const reparsed = yield* decodePoolConfig(encoded);
    assert.deepStrictEqual(reparsed, decoded);
  }),
);

it.effect("ProviderPoolConfig accepts every engine strategy literal", () =>
  Effect.gen(function* () {
    for (const strategy of ["leastUsed", "earliestReset", "roundRobin", "priority"] as const) {
      const parsed = yield* decodePoolConfig({ driver: "codex", strategy });
      assert.strictEqual(parsed.strategy, strategy);
    }
    const bad = yield* Effect.exit(decodePoolConfig({ driver: "codex", strategy: "random" }));
    assert.isTrue(bad._tag === "Failure");
  }),
);

it.effect("ProviderPoolMutation decodes create/upsert/remove variants", () =>
  Effect.gen(function* () {
    const pool = { driver: "codex" as const };
    const create = yield* decodePoolMutation({
      operation: "create",
      poolId: "codex-pool",
      pool,
    });
    assert.strictEqual(create.operation, "create");
    const upsert = yield* decodePoolMutation({
      operation: "upsert",
      poolId: "codex-pool",
      pool,
    });
    assert.strictEqual(upsert.operation, "upsert");
    const remove = yield* decodePoolMutation({ operation: "remove", poolId: "codex-pool" });
    assert.strictEqual(remove.operation, "remove");
    assert.strictEqual(remove.poolId, ProviderPoolId.make("codex-pool"));
  }),
);

it.effect("ProviderPoolStatesResult decodes a daemon snapshot with optional keys absent", () =>
  Effect.gen(function* () {
    const parsed = yield* decodePoolStatesResult({
      pools: [
        {
          poolId: "claude-team",
          members: [
            {
              instanceId: "claudeAgent",
              eligible: true,
              effectiveUsedFraction: 0.42,
              windows: [{ kind: "session", usedFraction: 0.42, resetAtMs: 1000 }],
            },
            {
              instanceId: "claude_work",
              eligible: false,
              effectiveUsedFraction: 1,
              cooldown: { kind: "quota", untilMs: 2000 },
            },
          ],
          nextAvailableAtMs: 2000,
        },
      ],
    });
    const [pool] = parsed.pools;
    assert.strictEqual(pool?.poolId, ProviderPoolId.make("claude-team"));
    assert.strictEqual(pool?.members.length, 2);
    const [first, second] = pool?.members ?? [];
    assert.strictEqual(first?.eligible, true);
    assert.strictEqual(first?.windows[0]?.kind, "session");
    assert.strictEqual(second?.cooldown?.kind, "quota");
    assert.strictEqual(pool?.nextAvailableAtMs, 2000);
  }),
);

const decodeChainConfig = Schema.decodeUnknownEffect(ProviderFailoverChainConfig);

it.effect("ProviderFailoverChainConfig applies defaults and round-trips ordered pool hops", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeChainConfig({
      displayName: "Claude then Codex",
      hops: [{ poolId: "claude-team" }, { poolId: "codex-overflow" }],
    });
    assert.strictEqual(parsed.enabled, true);
    assert.strictEqual(parsed.returnToPreferred, false);
    assert.deepStrictEqual(parsed.hops, [
      { poolId: ProviderPoolId.make("claude-team") },
      { poolId: ProviderPoolId.make("codex-overflow") },
    ]);
  }),
);

it.effect("ProviderFailoverChainConfig accepts a direct instance hop with a model override", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeChainConfig({
      hops: [{ poolId: "claude-team" }, { instanceId: "codex", model: "gpt-5-codex" }],
      enabled: false,
    });
    assert.strictEqual(parsed.enabled, false);
    assert.strictEqual(parsed.hops[1]?.instanceId, ProviderInstanceId.make("codex"));
    assert.strictEqual(parsed.hops[1]?.model, "gpt-5-codex");
  }),
);

it.effect("ProviderFailoverChainConfig rejects ambiguous or empty hops", () =>
  Effect.gen(function* () {
    for (const hop of [{}, { poolId: "claude-team", instanceId: "codex" }]) {
      const result = yield* Effect.exit(decodeChainConfig({ hops: [hop] }));
      assert.isTrue(result._tag === "Failure");
    }
    const empty = yield* Effect.exit(decodeChainConfig({ hops: [] }));
    assert.isTrue(empty._tag === "Failure");
  }),
);
