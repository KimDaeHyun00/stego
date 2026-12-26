import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2ThreadTextDelta,
  OrchestrationV2TurnItem,
  PlanId,
  TurnItemId,
} from "@stego-dev/contracts";
import type * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { omitLocalVisibleTurnItems } from "@stego-dev/shared/orchestrationV2BoundedSnapshot";
import { dedupeSnapshotBodies } from "@stego-dev/shared/orchestrationV2DedupedBodies";

import { isKnownTextAppendExtension } from "./Adapters/ProviderTextDeltaCoalescer.ts";
import {
  buildBoundedThreadProjection,
  type BoundedProjectionResult,
} from "./threadHistoryPaging.ts";
import {
  capProjectionCheckpointFilesForWire,
  compactProjectionItemBodiesForWire,
  projectThreadProjectionForWire,
} from "./WireProjection.ts";

export const THREAD_RESUME_MAX_REPLAY_EVENTS = 128;

export const THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES = 1_048_576;

/** Decoded objects and temporary strings exceed stored JSON size, even before wire slimming. */
const THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES = 1_048_576;

export function isThreadReplayRawPayloadSafe(rawPayloadBytes: number): boolean {
  return rawPayloadBytes <= THREAD_RESUME_MAX_RAW_PAYLOAD_BYTES;
}

export function threadReplayEncodedBytes(
  items: ReadonlyArray<unknown>,
  limit: number = THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES,
): number {
  let total = 0;
  for (const item of items) {
    const encoded = JSON.stringify(item);
    total += Buffer.byteLength(encoded ?? "", "utf8");
    if (total > limit) break;
  }
  return total;
}

type ThreadSnapshotStreamItem = Extract<
  OrchestrationV2ThreadStreamItem,
  { readonly kind: "snapshot" }
>;

export function boundedSnapshotResponseFields(input: {
  readonly bounded: BoundedProjectionResult;
  readonly compactTurnItems: boolean;
  readonly dedupeBodies: boolean;
  readonly compactIds: boolean;
  readonly compactItemBodies?: boolean;
}) {
  const { bounded } = input;
  const capped = capProjectionCheckpointFilesForWire(bounded.projection);
  const compacted =
    input.compactItemBodies === true ? compactProjectionItemBodiesForWire(capped) : capped;
  // Dedupe keeps shared items one object, which the compaction's identity check needs.
  const projection = input.dedupeBodies ? dedupeSnapshotBodies(compacted) : compacted;
  const compactProjection = input.compactTurnItems ? omitLocalVisibleTurnItems(projection) : null;
  return {
    projection: compactProjection ?? projection,
    historyCursor: bounded.historyCursor,
    hasMoreHistory: bounded.hasMoreHistory,
    latestLocalTurnOrdinal: bounded.latestLocalTurnOrdinal,
    ...(compactProjection === null ? {} : { turnItemsOmitLocalVisible: true as const }),
    ...(input.compactIds ? { idTable: true as const } : {}),
  };
}

export function buildBoundedThreadStreamSnapshot(input: {
  readonly snapshotSequence: number;
  readonly projection: OrchestrationV2ThreadProjection;
  readonly compactTurnItems?: boolean;
  readonly dedupeBodies?: boolean;
  readonly compactIds?: boolean;
  readonly compactItemBodies?: boolean;
  readonly pruneOffWindowMessages?: boolean;
}): ThreadSnapshotStreamItem {
  const bounded = buildBoundedThreadProjection({
    snapshotSequence: input.snapshotSequence,
    projection: projectThreadProjectionForWire(input.projection),
    pruneOffWindowMessages: input.pruneOffWindowMessages === true,
  });
  return {
    kind: "snapshot",
    snapshotSequence: input.snapshotSequence,
    ...boundedSnapshotResponseFields({
      bounded,
      compactTurnItems: input.compactTurnItems === true,
      dedupeBodies: input.dedupeBodies === true,
      compactIds: input.compactIds === true,
      compactItemBodies: input.compactItemBodies === true,
    }),
  };
}

export type ThreadResumePlan =
  | {
      readonly mode: "replay";
      readonly afterSequence: number;
      readonly throughSequence: number;
    }
  | { readonly mode: "snapshot" };

/** Bound event count and encoded bytes; replace excessive replay with one current snapshot. */
export function decideThreadResume(input: {
  readonly afterSequence: number;
  readonly highWater: number;
  readonly replayEventCount: number;
  readonly replayEncodedBytes: number;
}): ThreadResumePlan {
  if (
    input.afterSequence > input.highWater ||
    input.replayEventCount > THREAD_RESUME_MAX_REPLAY_EVENTS ||
    input.replayEncodedBytes > THREAD_RESUME_MAX_REPLAY_ENCODED_BYTES
  ) {
    return { mode: "snapshot" };
  }
  return {
    mode: "replay",
    afterSequence: input.afterSequence,
    throughSequence: input.highWater,
  };
}

const LIVE_TEXT_DELTA_MEMORY = 32;

type StreamableTextTurnItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "assistant_message" | "reasoning" | "proposed_plan" }
>;
type StreamableProposedPlan = Extract<
  OrchestrationV2PlanArtifact,
  { readonly kind: "proposed_plan" }
>;

interface VerifiedPrefixPair {
  readonly previousText: string;
  readonly nextText: string;
}

const MESSAGE_EXCLUDED_KEYS = new Set(["text", "updatedAt", "streaming"]);
const TURN_ITEM_TEXT_EXCLUDED_KEYS = new Set([
  "text",
  "updatedAt",
  "streaming",
  "status",
  "completedAt",
]);
const TURN_ITEM_PLAN_EXCLUDED_KEYS = new Set([
  "markdown",
  "updatedAt",
  "streaming",
  "status",
  "completedAt",
]);
const PLAN_EXCLUDED_KEYS = new Set(["markdown"]);

// Subscribers share immutable PubSub event payloads; cache verified delta pairs per payload identity.
const sharedDeltaPairMatches = new WeakMap<object, WeakMap<object, boolean>>();

function getCachedPairMatch(previous: object, next: object): boolean | undefined {
  return sharedDeltaPairMatches.get(previous)?.get(next);
}

function setCachedPairMatch(previous: object, next: object, matched: boolean): boolean {
  let inner = sharedDeltaPairMatches.get(previous);
  if (inner === undefined) {
    inner = new WeakMap<object, boolean>();
    sharedDeltaPairMatches.set(previous, inner);
  }
  inner.set(next, matched);
  return matched;
}

function rememberBounded<K, V>(memory: Map<K, V>, key: K, value: V): void {
  memory.delete(key);
  memory.set(key, value);
  if (memory.size > LIVE_TEXT_DELTA_MEMORY) {
    memory.delete(memory.keys().next().value as K);
  }
}

function sameInstant(left: DateTime.Utc, right: DateTime.Utc): boolean {
  return left === right || DateTime.toEpochMillis(left) === DateTime.toEpochMillis(right);
}

function sameNullableInstant(left: DateTime.Utc | null, right: DateTime.Utc | null): boolean {
  return left === right || (left !== null && right !== null && sameInstant(left, right));
}

function countOwnKeys(value: object): number {
  let count = 0;
  for (const key in value) {
    if (Object.prototype.hasOwnProperty.call(value, key)) {
      count += 1;
    }
  }
  return count;
}

function sameFieldValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return false;
  }
  if (DateTime.isDateTime(left) || DateTime.isDateTime(right)) {
    return (
      DateTime.isDateTime(left) &&
      DateTime.isDateTime(right) &&
      DateTime.toEpochMillis(left) === DateTime.toEpochMillis(right)
    );
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!sameFieldValue(left[index], right[index])) return false;
    }
    return true;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  let leftCount = 0;
  for (const key in leftRecord) {
    if (!Object.prototype.hasOwnProperty.call(leftRecord, key)) continue;
    leftCount += 1;
    if (
      !Object.prototype.hasOwnProperty.call(rightRecord, key) ||
      !sameFieldValue(leftRecord[key], rightRecord[key])
    ) {
      return false;
    }
  }
  return leftCount === countOwnKeys(rightRecord);
}

function sameOptionalField<T extends object, K extends keyof T>(
  previous: T,
  next: T,
  key: K,
): -1 | 0 | 1 {
  const hasPrevious = Object.prototype.hasOwnProperty.call(previous, key);
  const hasNext = Object.prototype.hasOwnProperty.call(next, key);
  if (!hasPrevious && !hasNext) return 0;
  if (hasPrevious !== hasNext) return -1;
  return sameFieldValue(previous[key], next[key]) ? 1 : -1;
}

function sameOwnFieldsExcept(
  previous: object,
  next: object,
  excludedKeys: ReadonlySet<string>,
): boolean {
  const prevRecord = previous as Record<string, unknown>;
  const nextRecord = next as Record<string, unknown>;
  let prevCount = 0;
  for (const key in prevRecord) {
    if (!Object.prototype.hasOwnProperty.call(prevRecord, key)) continue;
    prevCount += 1;
    if (excludedKeys.has(key)) {
      if (!Object.prototype.hasOwnProperty.call(nextRecord, key)) return false;
      continue;
    }
    if (
      !Object.prototype.hasOwnProperty.call(nextRecord, key) ||
      !sameFieldValue(prevRecord[key], nextRecord[key])
    ) {
      return false;
    }
  }
  return prevCount === countOwnKeys(nextRecord);
}

function isTextAppendExtension(
  previousText: string,
  nextText: string,
  verifiedPrefix?: VerifiedPrefixPair,
): boolean {
  const prevLen = previousText.length;
  const nextLen = nextText.length;
  if (nextLen < prevLen) return false;
  if (prevLen === 0 || previousText === nextText) return true;
  if (
    verifiedPrefix !== undefined &&
    verifiedPrefix.previousText === previousText &&
    verifiedPrefix.nextText === nextText
  ) {
    return true;
  }
  // O(1) boundary fast-reject before provenance check or full prefix scan.
  if (
    nextText.charCodeAt(prevLen - 1) !== previousText.charCodeAt(prevLen - 1) ||
    nextText.charCodeAt(0) !== previousText.charCodeAt(0) ||
    (prevLen > 2 && nextText.charCodeAt(prevLen >>> 1) !== previousText.charCodeAt(prevLen >>> 1))
  ) {
    return false;
  }
  if (isKnownTextAppendExtension(previousText, nextText)) {
    return true;
  }
  return nextText.startsWith(previousText);
}

function isStreamableTextTurnItem(item: OrchestrationV2TurnItem): item is StreamableTextTurnItem {
  return (
    item.type === "assistant_message" || item.type === "reasoning" || item.type === "proposed_plan"
  );
}

function isStreamableProposedPlan(
  plan: OrchestrationV2PlanArtifact,
): plan is StreamableProposedPlan {
  return plan.kind === "proposed_plan" && (plan.status === "draft" || plan.status === "active");
}

function turnItemText(item: StreamableTextTurnItem): string {
  return item.type === "proposed_plan" ? item.markdown : item.text;
}

function sameMessageExceptStreamingFields(
  previous: OrchestrationV2ConversationMessage,
  next: OrchestrationV2ConversationMessage,
): boolean {
  if (
    previous.id !== next.id ||
    previous.threadId !== next.threadId ||
    previous.runId !== next.runId ||
    previous.nodeId !== next.nodeId ||
    previous.role !== next.role ||
    previous.createdBy !== next.createdBy ||
    previous.creationSource !== next.creationSource ||
    !sameInstant(previous.createdAt, next.createdAt)
  ) {
    return false;
  }
  if (
    previous.attachments !== next.attachments &&
    (previous.attachments.length !== 0 || next.attachments.length !== 0) &&
    !sameFieldValue(previous.attachments, next.attachments)
  ) {
    return false;
  }
  let expectedKeys = 12;
  const opt1 = sameOptionalField(previous, next, "notification");
  if (opt1 < 0) return false;
  expectedKeys += opt1;
  const opt2 = sameOptionalField(previous, next, "scheduledTaskId");
  if (opt2 < 0) return false;
  expectedKeys += opt2;
  const opt3 = sameOptionalField(previous, next, "followsThreadSelection");
  if (opt3 < 0) return false;
  expectedKeys += opt3;
  const opt4 = sameOptionalField(previous, next, "senderThreadId");
  if (opt4 < 0) return false;
  expectedKeys += opt4;
  const opt5 = sameOptionalField(previous, next, "linkedSender");
  if (opt5 < 0) return false;
  expectedKeys += opt5;
  const opt6 = sameOptionalField(previous, next, "idleCompaction");
  if (opt6 < 0) return false;
  expectedKeys += opt6;
  const opt7 = sameOptionalField(previous, next, "workflowScript");
  if (opt7 < 0) return false;
  expectedKeys += opt7;
  const opt8 = sameOptionalField(previous, next, "context");
  if (opt8 < 0) return false;
  expectedKeys += opt8;
  const opt9 = sameOptionalField(previous, next, "delegatedCompletion");
  if (opt9 < 0) return false;
  expectedKeys += opt9;

  if (countOwnKeys(previous) === expectedKeys && countOwnKeys(next) === expectedKeys) {
    return true;
  }
  return sameOwnFieldsExcept(previous, next, MESSAGE_EXCLUDED_KEYS);
}

function sameTurnItemExceptStreamingFields(
  previous: StreamableTextTurnItem,
  next: StreamableTextTurnItem,
): boolean {
  if (
    previous.type !== next.type ||
    previous.id !== next.id ||
    previous.threadId !== next.threadId ||
    previous.runId !== next.runId ||
    previous.nodeId !== next.nodeId ||
    previous.providerThreadId !== next.providerThreadId ||
    previous.providerTurnId !== next.providerTurnId ||
    previous.parentItemId !== next.parentItemId ||
    previous.ordinal !== next.ordinal ||
    previous.title !== next.title ||
    !sameNullableInstant(previous.startedAt, next.startedAt) ||
    !sameFieldValue(previous.nativeItemRef, next.nativeItemRef)
  ) {
    return false;
  }
  let expectedKeys = 14;
  const base1 = sameOptionalField(previous, next, "deferredWork");
  if (base1 < 0) return false;
  expectedKeys += base1;
  const base2 = sameOptionalField(previous, next, "toolNonExecutionKind");
  if (base2 < 0) return false;
  expectedKeys += base2;
  const base3 = sameOptionalField(previous, next, "toolSurface");
  if (base3 < 0) return false;
  expectedKeys += base3;
  const base4 = sameOptionalField(previous, next, "toolIcon");
  if (base4 < 0) return false;
  expectedKeys += base4;
  const base5 = sameOptionalField(previous, next, "toolSource");
  if (base5 < 0) return false;
  expectedKeys += base5;

  if (previous.type === "assistant_message" && next.type === "assistant_message") {
    if (previous.messageId !== next.messageId) return false;
    expectedKeys += 4;
    const msg1 = sameOptionalField(previous, next, "phase");
    if (msg1 < 0) return false;
    expectedKeys += msg1;
    const msg2 = sameOptionalField(previous, next, "delivery");
    if (msg2 < 0) return false;
    expectedKeys += msg2;
    const msg3 = sameOptionalField(previous, next, "textOmitted");
    if (msg3 < 0) return false;
    expectedKeys += msg3;
    const msg4 = sameOptionalField(previous, next, "attachments");
    if (msg4 < 0) return false;
    expectedKeys += msg4;
    if (countOwnKeys(previous) === expectedKeys && countOwnKeys(next) === expectedKeys) {
      return true;
    }
    return sameOwnFieldsExcept(previous, next, TURN_ITEM_TEXT_EXCLUDED_KEYS);
  }
  if (previous.type === "reasoning" && next.type === "reasoning") {
    expectedKeys += 3;
    const r1 = sameOptionalField(previous, next, "textOmitted");
    if (r1 < 0) return false;
    expectedKeys += r1;
    if (countOwnKeys(previous) === expectedKeys && countOwnKeys(next) === expectedKeys) {
      return true;
    }
    return sameOwnFieldsExcept(previous, next, TURN_ITEM_TEXT_EXCLUDED_KEYS);
  }
  if (previous.type === "proposed_plan" && next.type === "proposed_plan") {
    if (previous.planId !== next.planId) return false;
    expectedKeys += 4;
    if (countOwnKeys(previous) === expectedKeys && countOwnKeys(next) === expectedKeys) {
      return true;
    }
    return sameOwnFieldsExcept(previous, next, TURN_ITEM_PLAN_EXCLUDED_KEYS);
  }
  return false;
}

function samePlanExceptMarkdown(
  previous: StreamableProposedPlan,
  next: StreamableProposedPlan,
): boolean {
  if (
    previous.id !== next.id ||
    previous.threadId !== next.threadId ||
    previous.runId !== next.runId ||
    previous.nodeId !== next.nodeId ||
    previous.status !== next.status ||
    previous.kind !== next.kind
  ) {
    return false;
  }
  let expectedKeys = 7;
  const opt1 = sameOptionalField(previous, next, "detailInTurnItem");
  if (opt1 < 0) return false;
  expectedKeys += opt1;
  if (countOwnKeys(previous) === expectedKeys && countOwnKeys(next) === expectedKeys) {
    return true;
  }
  return sameOwnFieldsExcept(previous, next, PLAN_EXCLUDED_KEYS);
}

function matchMessageDelta(
  previous: OrchestrationV2ConversationMessage | undefined,
  next: OrchestrationV2ConversationMessage,
  occurredAt: DateTime.Utc,
) {
  if (
    previous === undefined ||
    !previous.streaming ||
    previous.id !== next.id ||
    previous.role !== next.role ||
    next.text.length < previous.text.length
  ) {
    return null;
  }
  const cached = getCachedPairMatch(previous, next);
  const matched =
    cached !== undefined
      ? cached
      : setCachedPairMatch(
          previous,
          next,
          sameMessageExceptStreamingFields(previous, next) &&
            isTextAppendExtension(previous.text, next.text),
        );
  if (!matched) {
    return null;
  }
  return {
    offset: previous.text.length,
    chunk: next.text.slice(previous.text.length),
    done: !next.streaming,
    occurredAt,
    updatedAt: next.updatedAt,
    previousText: previous.text,
    nextText: next.text,
    next,
  } as const;
}

function matchTurnItemDelta(
  previous: StreamableTextTurnItem | undefined,
  next: OrchestrationV2TurnItem,
  occurredAt: DateTime.Utc,
  verifiedPrefix?: VerifiedPrefixPair,
) {
  if (
    previous === undefined ||
    !isStreamableTextTurnItem(next) ||
    previous.type !== next.type ||
    !previous.streaming ||
    previous.status !== "running" ||
    (next.type === "assistant_message" && next.textOmitted === true)
  ) {
    return null;
  }
  let done = false;
  if (next.streaming) {
    if (next.status !== "running" || !sameNullableInstant(next.completedAt, previous.completedAt)) {
      return null;
    }
  } else {
    if (
      next.status !== "completed" ||
      next.completedAt === null ||
      !sameInstant(next.completedAt, next.updatedAt)
    ) {
      return null;
    }
    done = true;
  }
  const previousText = turnItemText(previous);
  const nextText = turnItemText(next);
  if (nextText.length < previousText.length) {
    return null;
  }
  const cached = getCachedPairMatch(previous, next);
  const matched =
    cached !== undefined
      ? cached
      : setCachedPairMatch(
          previous,
          next,
          sameTurnItemExceptStreamingFields(previous, next) &&
            isTextAppendExtension(previousText, nextText, verifiedPrefix),
        );
  if (!matched) {
    return null;
  }
  return {
    offset: previousText.length,
    chunk: nextText.slice(previousText.length),
    done,
    occurredAt,
    updatedAt: next.updatedAt,
    next,
  } as const;
}

function matchPlanDelta(
  previous: StreamableProposedPlan | undefined,
  next: OrchestrationV2PlanArtifact,
  occurredAt: DateTime.Utc,
) {
  if (
    previous === undefined ||
    !isStreamableProposedPlan(next) ||
    previous.status !== next.status ||
    next.markdown.length < previous.markdown.length
  ) {
    return null;
  }
  const cached = getCachedPairMatch(previous, next);
  const matched =
    cached !== undefined
      ? cached
      : setCachedPairMatch(
          previous,
          next,
          samePlanExceptMarkdown(previous, next) &&
            isTextAppendExtension(previous.markdown, next.markdown),
        );
  if (!matched) {
    return null;
  }
  return {
    offset: previous.markdown.length,
    chunk: next.markdown.slice(previous.markdown.length),
    occurredAt,
    previousText: previous.markdown,
    nextText: next.markdown,
    next,
  } as const;
}

function makeLiveTextDeltaBatchEncoder(): (
  items: Arr.NonEmptyReadonlyArray<OrchestrationV2ThreadStreamItem>,
) => Arr.NonEmptyReadonlyArray<OrchestrationV2ThreadStreamItem> {
  const messages = new Map<MessageId, OrchestrationV2ConversationMessage>();
  const turnItems = new Map<TurnItemId, StreamableTextTurnItem>();
  const plans = new Map<PlanId, StreamableProposedPlan>();

  const clear = () => {
    messages.clear();
    turnItems.clear();
    plans.clear();
  };

  const recordMessage = (message: OrchestrationV2ConversationMessage) => {
    if (message.streaming) rememberBounded(messages, message.id, message);
    else messages.delete(message.id);
  };

  const recordTurnItem = (turnItem: OrchestrationV2TurnItem) => {
    if (
      isStreamableTextTurnItem(turnItem) &&
      turnItem.streaming &&
      turnItem.status === "running" &&
      !(turnItem.type === "assistant_message" && turnItem.textOmitted === true)
    ) {
      rememberBounded(turnItems, turnItem.id, turnItem);
      return;
    }
    turnItems.delete(turnItem.id);
  };

  const recordPlan = (plan: OrchestrationV2PlanArtifact) => {
    if (isStreamableProposedPlan(plan)) rememberBounded(plans, plan.id, plan);
    else plans.delete(plan.id);
  };

  const seedFromSnapshot = (snapshot: ThreadSnapshotStreamItem) => {
    clear();
    const messageTextById = new Map(
      snapshot.projection.messages.map((message) => [message.id, message.text] as const),
    );
    for (const message of snapshot.projection.messages) {
      if (message.streaming) rememberBounded(messages, message.id, message);
    }
    for (const plan of snapshot.projection.plans) {
      if (isStreamableProposedPlan(plan)) rememberBounded(plans, plan.id, plan);
    }
    // Snapshots can omit local visible turnItems and blank mirrored message text; mirror what the client restores.
    const seedTurnItem = (turnItem: OrchestrationV2TurnItem) => {
      if (
        !isStreamableTextTurnItem(turnItem) ||
        !turnItem.streaming ||
        turnItem.status !== "running"
      ) {
        return;
      }
      if (turnItem.type === "assistant_message" && turnItem.textOmitted === true) {
        const restoredText = messageTextById.get(turnItem.messageId);
        if (restoredText === undefined) return;
        const { textOmitted: _textOmitted, ...rest } = turnItem;
        rememberBounded(turnItems, turnItem.id, { ...rest, text: restoredText });
        return;
      }
      rememberBounded(turnItems, turnItem.id, turnItem);
    };
    for (const turnItem of snapshot.projection.turnItems) seedTurnItem(turnItem);
    if (snapshot.turnItemsOmitLocalVisible === true) {
      for (const row of snapshot.projection.visibleTurnItems) {
        if (row.visibility === "local" || row.sourceThreadId === snapshot.projection.thread.id) {
          seedTurnItem(row.item);
        }
      }
    }
  };

  return (items) => {
    const out: Array<OrchestrationV2ThreadStreamItem> = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!;
      if (item.kind === "snapshot") {
        seedFromSnapshot(item);
        out.push(item);
        continue;
      }
      if (item.kind !== "event") {
        out.push(item);
        continue;
      }
      const { event } = item;
      if (event.type === "thread.deleted") {
        clear();
        out.push(item);
        continue;
      }
      if (event.type === "message.updated") {
        const matched = matchMessageDelta(
          messages.get(event.payload.id),
          event.payload,
          event.occurredAt,
        );
        if (matched === null) {
          recordMessage(event.payload);
          out.push(item);
          continue;
        }
        const nextItem = items[index + 1];
        if (
          nextItem !== undefined &&
          nextItem.kind === "event" &&
          nextItem.event.type === "turn-item.updated" &&
          nextItem.event.threadId === event.threadId &&
          nextItem.sequence >= item.sequence &&
          nextItem.event.payload.type === "assistant_message" &&
          nextItem.event.payload.messageId === event.payload.id
        ) {
          const mirror = matchTurnItemDelta(
            turnItems.get(nextItem.event.payload.id),
            nextItem.event.payload,
            nextItem.event.occurredAt,
            matched,
          );
          if (
            mirror !== null &&
            mirror.offset === matched.offset &&
            mirror.chunk === matched.chunk &&
            mirror.done === matched.done
          ) {
            recordMessage(matched.next);
            recordTurnItem(mirror.next);
            const occurredAt = mirror.occurredAt;
            const delta: OrchestrationV2ThreadTextDelta = {
              kind: "text-delta",
              sequence: nextItem.sequence,
              target: "message",
              id: matched.next.id,
              mirrorItemId: mirror.next.id,
              offset: matched.offset,
              chunk: matched.chunk,
              occurredAt,
              ...(sameInstant(matched.updatedAt, occurredAt)
                ? {}
                : { updatedAt: matched.updatedAt }),
              ...(sameInstant(mirror.updatedAt, matched.updatedAt)
                ? {}
                : { mirrorUpdatedAt: mirror.updatedAt }),
              ...(matched.done ? { done: true as const } : {}),
            };
            out.push(delta);
            index += 1;
            continue;
          }
        }
        recordMessage(matched.next);
        const delta: OrchestrationV2ThreadTextDelta = {
          kind: "text-delta",
          sequence: item.sequence,
          target: "message",
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
          ...(sameInstant(matched.updatedAt, matched.occurredAt)
            ? {}
            : { updatedAt: matched.updatedAt }),
          ...(matched.done ? { done: true as const } : {}),
        };
        out.push(delta);
        continue;
      }
      if (event.type === "plan.updated") {
        const matched = matchPlanDelta(
          plans.get(event.payload.id),
          event.payload,
          event.occurredAt,
        );
        if (matched === null) {
          recordPlan(event.payload);
          out.push(item);
          continue;
        }
        const nextItem = items[index + 1];
        if (
          nextItem !== undefined &&
          nextItem.kind === "event" &&
          nextItem.event.type === "turn-item.updated" &&
          nextItem.event.threadId === event.threadId &&
          nextItem.sequence >= item.sequence &&
          nextItem.event.payload.type === "proposed_plan" &&
          nextItem.event.payload.planId === event.payload.id
        ) {
          const mirror = matchTurnItemDelta(
            turnItems.get(nextItem.event.payload.id),
            nextItem.event.payload,
            nextItem.event.occurredAt,
            matched,
          );
          if (
            mirror !== null &&
            !mirror.done &&
            mirror.offset === matched.offset &&
            mirror.chunk === matched.chunk
          ) {
            recordPlan(matched.next);
            recordTurnItem(mirror.next);
            const occurredAt = mirror.occurredAt;
            const delta: OrchestrationV2ThreadTextDelta = {
              kind: "text-delta",
              sequence: nextItem.sequence,
              target: "plan",
              id: matched.next.id,
              mirrorItemId: mirror.next.id,
              offset: matched.offset,
              chunk: matched.chunk,
              occurredAt,
              ...(sameInstant(mirror.updatedAt, occurredAt)
                ? {}
                : { mirrorUpdatedAt: mirror.updatedAt }),
            };
            out.push(delta);
            index += 1;
            continue;
          }
        }
        recordPlan(matched.next);
        const delta: OrchestrationV2ThreadTextDelta = {
          kind: "text-delta",
          sequence: item.sequence,
          target: "plan",
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
        };
        out.push(delta);
        continue;
      }
      if (event.type === "turn-item.updated") {
        const matched = matchTurnItemDelta(
          turnItems.get(event.payload.id),
          event.payload,
          event.occurredAt,
        );
        if (matched === null) {
          recordTurnItem(event.payload);
          out.push(item);
          continue;
        }
        recordTurnItem(matched.next);
        const delta: OrchestrationV2ThreadTextDelta = {
          kind: "text-delta",
          sequence: item.sequence,
          target: "turn-item",
          id: matched.next.id,
          offset: matched.offset,
          chunk: matched.chunk,
          occurredAt: matched.occurredAt,
          ...(sameInstant(matched.updatedAt, matched.occurredAt)
            ? {}
            : { updatedAt: matched.updatedAt }),
          ...(matched.done ? { done: true as const } : {}),
        };
        out.push(delta);
        continue;
      }
      out.push(item);
    }
    return isNonEmpty(out) ? out : items;
  };
}

function isNonEmpty<A>(items: ReadonlyArray<A>): items is Arr.NonEmptyReadonlyArray<A> {
  return items.length > 0;
}

/**
 * Per-subscriber wire encoder: replaces append-only streaming text/reasoning/plan updates with
 * compact `text-delta` items and fuses adjacent mirrored record+turn-item updates into one frame.
 */
export function withLiveTextDeltas<E, R>(
  stream: Stream.Stream<OrchestrationV2ThreadStreamItem, E, R>,
): Stream.Stream<OrchestrationV2ThreadStreamItem, E, R> {
  return Stream.fromPull(
    Effect.gen(function* () {
      const pull = yield* Stream.toPull(stream);
      const encodeBatch = makeLiveTextDeltaBatchEncoder();
      return Effect.map(pull, encodeBatch);
    }),
  ).pipe(Stream.scoped);
}
