import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ModelSelection } from "./modelSelection.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderPoolId } from "./providerPool.ts";

const decodeModelSelection = Schema.decodeUnknownEffect(ModelSelection);
const encodeModelSelection = Schema.encodeUnknownEffect(ModelSelection);

it.effect("ModelSelection migrates legacy `provider` field to `instanceId`", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeModelSelection({
      provider: "codex",
      model: "gpt-5-codex",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    assert.strictEqual(parsed.instanceId, ProviderInstanceId.make("codex"));
    assert.strictEqual(parsed.model, "gpt-5-codex");
    assert.deepStrictEqual(parsed.options, [{ id: "reasoningEffort", value: "high" }]);
  }),
);

it.effect("ModelSelection prefers explicit instanceId over legacy provider", () =>
  Effect.gen(function* () {
    const parsed = yield* decodeModelSelection({
      provider: "codex",
      instanceId: "codex_personal",
      model: "gpt-5-codex",
    });
    assert.strictEqual(parsed.instanceId, ProviderInstanceId.make("codex_personal"));
  }),
);

it.effect(
  "normalizes legacy object-shaped options on decode and re-encodes as a canonical array",
  () =>
    Effect.gen(function* () {
      const decoded = yield* decodeModelSelection({
        provider: "claudeAgent",
        model: "claude-opus-4-6",
        options: {
          effort: "max",
          fastMode: true,

          emptyStr: "   ",
          nullish: null,
          nested: { foo: 1 },
        },
      });
      assert.deepStrictEqual(decoded.options, [
        { id: "effort", value: "max" },
        { id: "fastMode", value: true },
      ]);
      const encoded = yield* encodeModelSelection(decoded);
      assert.deepStrictEqual(encoded.options, decoded.options);
    }),
);

it.effect("ModelSelection round-trips poolId through decode and encode", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeModelSelection({
      instanceId: "claudeAgent",
      model: "claude-opus-4-6",
      poolId: "claude-team",
    });
    assert.strictEqual(decoded.poolId, ProviderPoolId.make("claude-team"));
    const encoded = yield* encodeModelSelection(decoded);
    assert.strictEqual(encoded.poolId, "claude-team");
    const reparsed = yield* decodeModelSelection(encoded);
    assert.strictEqual(reparsed.poolId, ProviderPoolId.make("claude-team"));
  }),
);

it.effect("ModelSelection without poolId decodes with the key absent", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeModelSelection({
      provider: "codex",
      model: "gpt-5-codex",
    });
    assert.strictEqual(decoded.poolId, undefined);
    assert.isFalse(Object.hasOwn(decoded, "poolId"));
    const encoded = yield* encodeModelSelection(decoded);
    assert.strictEqual(encoded.poolId, undefined);
  }),
);

it.effect("ModelSelection rejects a poolId that is not a valid pool slug", () =>
  Effect.gen(function* () {
    const result = yield* Effect.exit(
      decodeModelSelection({
        instanceId: "claudeAgent",
        model: "claude-opus-4-6",
        poolId: "9bad slug!",
      }),
    );
    assert.isTrue(result._tag === "Failure");
  }),
);

it.effect("ModelSelection round-trips failover chain cursor state", () =>
  Effect.gen(function* () {
    const decoded = yield* decodeModelSelection({
      instanceId: "codex",
      model: "gpt-5-codex",
      poolId: "codex-overflow",
      chainId: "chain_claude_codex",
      chainHopIndex: 1,
    });
    assert.strictEqual(decoded.chainId, "chain_claude_codex");
    assert.strictEqual(decoded.chainHopIndex, 1);
    const encoded = yield* encodeModelSelection(decoded);
    assert.strictEqual(encoded.chainId, "chain_claude_codex");
    assert.strictEqual(encoded.chainHopIndex, 1);
    const reparsed = yield* decodeModelSelection(encoded);
    assert.strictEqual(reparsed.chainHopIndex, 1);
  }),
);
