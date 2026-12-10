import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe } from "vite-plus/test";
import type * as ProviderAdapter from "@stego-dev/provider-core/server/ProviderAdapter";

import {
  integrationHarnessLayer,
  runScriptedAdapterTurn,
} from "./ProviderIngestionMirror.integrationHarness.ts";

type SemanticEntry = Readonly<Record<string, unknown>>;

const nativeItemId = (value: unknown): string | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const reference = Reflect.get(value, "nativeItemRef");
  if (typeof reference !== "object" || reference === null) return undefined;
  const nativeId = Reflect.get(reference, "nativeId");
  return typeof nativeId === "string" ? nativeId : undefined;
};

const textLike = (item: Record<string, unknown>): unknown =>
  item.text ?? item.markdown ?? item.output ?? item.input;

const streamKey = (type: string, item: Record<string, unknown>) =>
  `${type}:${nativeItemId(item) ?? String(item.id)}`;

const semanticProjection = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterV2Event>) => {
  const finalStreaming = new Map<string, SemanticEntry>();
  const outputByItem = new Map<string, string>();
  const ordered: Array<SemanticEntry> = [];

  for (const event of events) {
    if (event.type === "message.updated" && event.message.role === "assistant") {
      ordered.push({
        type: "assistant-message",
        text: event.message.text,
        streaming: event.message.streaming,
      });
      continue;
    }
    if (event.type === "turn_item.updated") {
      const item = event.turnItem as unknown as Record<string, unknown>;
      const type = String(item.type);
      if (
        (type === "assistant_message" || type === "reasoning" || type === "proposed_plan") &&
        item.streaming === true
      ) {
        finalStreaming.set(streamKey(type, item), {
          type,
          nativeItemId: nativeItemId(item),
          status: item.status,
          text: textLike(item),
        });
      }
      ordered.push({
        type: `item:${type}`,
        nativeItemId: nativeItemId(item),
        ordinal: item.ordinal,
        status: item.status,
        streaming: item.streaming,
        text: type === "command_execution" ? item.input : textLike(item),
        output: type === "command_execution" ? item.output : undefined,
        exitCode: type === "command_execution" ? item.exitCode : undefined,
      });
      continue;
    }
    if (event.type === "command_output.delta") {
      outputByItem.set(
        String(event.itemId),
        `${outputByItem.get(String(event.itemId)) ?? ""}${event.chunk}`,
      );
      ordered.push({ type: "command-output-delta", itemId: event.itemId, chunk: event.chunk });
      continue;
    }
    if (event.type === "provider_turn.updated") {
      ordered.push({ type: "provider-turn", status: event.providerTurn.status });
      continue;
    }
    if (event.type === "turn.terminal") {
      ordered.push({ type: "terminal", status: event.status, failure: event.failure });
      continue;
    }
    if (event.type === "plan.updated") {
      ordered.push({
        type: "plan",
        status: event.plan.status,
        markdown: event.plan.kind === "proposed_plan" ? event.plan.markdown : undefined,
      });
    }
  }

  // command_output.delta is append-only. Coalescing adjacent chunks for one item is
  // the documented normalization; ordering across different items is unchanged.
  const normalizedOutputOrder: Array<SemanticEntry> = [];
  for (const entry of ordered) {
    const previous = normalizedOutputOrder.at(-1);
    if (
      entry.type === "command-output-delta" &&
      previous?.type === "command-output-delta" &&
      previous.itemId === entry.itemId
    ) {
      normalizedOutputOrder[normalizedOutputOrder.length - 1] = {
        ...previous,
        chunk: `${previous.chunk}${entry.chunk}`,
      };
    } else {
      normalizedOutputOrder.push(entry);
    }
  }

  return {
    finalStreaming: Object.fromEntries(finalStreaming),
    outputByItem: Object.fromEntries(outputByItem),
    ordered: normalizedOutputOrder,
  };
};

describe("ProviderIngestionMirror full adapter integration", () => {
  it.live("matches legacy user-visible semantics through the full production adapter", () =>
    Effect.gen(function* () {
      const legacy = yield* runScriptedAdapterTurn({ mode: "legacy", scenario: "integration" });
      const mirror = yield* runScriptedAdapterTurn({ mode: "mirror", scenario: "integration" });
      const legacyProjection = semanticProjection(legacy.events);
      const mirrorProjection = semanticProjection(mirror.events);

      assert.deepEqual(mirrorProjection.finalStreaming, legacyProjection.finalStreaming);
      assert.deepEqual(mirrorProjection.outputByItem, legacyProjection.outputByItem);
      assert.deepEqual(mirrorProjection.ordered, legacyProjection.ordered);
      assert.isTrue(
        mirror.events.some(
          (event) => event.type === "turn.terminal" && event.status === "completed",
        ),
      );
      assert.isAbove(mirror.events.length, 10);
    }).pipe(Effect.provide(integrationHarnessLayer), Effect.scoped),
  );

  it.live("matches legacy user-visible semantics in explicit daemon-front mode", () =>
    Effect.gen(function* () {
      const legacy = yield* runScriptedAdapterTurn({ mode: "legacy", scenario: "integration" });
      const daemonFront = yield* runScriptedAdapterTurn({
        mode: "daemon-front",
        scenario: "integration",
      });
      const legacyProjection = semanticProjection(legacy.events);
      const daemonProjection = semanticProjection(daemonFront.events);
      assert.deepEqual(daemonProjection.finalStreaming, legacyProjection.finalStreaming);
      assert.deepEqual(daemonProjection.outputByItem, legacyProjection.outputByItem);
      assert.deepEqual(daemonProjection.ordered, legacyProjection.ordered);
      assert.isTrue(
        daemonFront.events.some(
          (event) => event.type === "turn.terminal" && event.status === "completed",
        ),
      );
    }).pipe(Effect.provide(integrationHarnessLayer), Effect.scoped),
  );

  it.live("fails the active session when the real daemon dies mid-stream", () =>
    Effect.gen(function* () {
      let daemonPid: number | undefined;
      let killed = false;
      const result = yield* runScriptedAdapterTurn({
        mode: "mirror",
        scenario: "integration",
        beforeStartTurn: (pidEffect) =>
          Effect.gen(function* () {
            const pid = yield* pidEffect;
            if (pid._tag === "Some") daemonPid = pid.value;
          }),
        expectStreamFailure: true,
        onEvent: (event) =>
          Effect.sync(() => {
            if (event.type === "provider_turn.updated" && !killed && daemonPid !== undefined) {
              killed = true;
              // The pid was captured from this test's own PooldClient session.
              process.kill(daemonPid);
            }
          }),
      });
      assert.isTrue(killed);
      assert.isDefined(result.streamFailure);
      // In production the session manager converts this stream failure into the active
      // turn's terminal failure; the adapter runtime contract itself fails the stream.
      assert.isFalse(
        result.events.some(
          (event) => event.type === "turn.terminal" && event.status === "completed",
        ),
      );
    }).pipe(Effect.provide(integrationHarnessLayer), Effect.scoped),
  );
});
