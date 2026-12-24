import { scopedThreadKey } from "@stego-dev/client-runtime/environment";
import type { PreparedConnection } from "@stego-dev/client-runtime/connection";
import { createRuntimeCommand, runAtomCommand } from "@stego-dev/client-runtime/state/runtime";
import { ThreadSnapshotLoader } from "@stego-dev/client-runtime/state/threads";
import type { ScopedThreadRef, ThreadId } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";

import { connectionAtomRuntime } from "../connection/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readPreparedConnection } from "./session";

export const THREAD_INTENT_PREFETCH_DELAY_MS = 80;
export const THREAD_INTENT_PREFETCH_MAX_SLOTS = 2;

export type ThreadIntentPrefetcher = (
  threadRef: ScopedThreadRef,
  options: { readonly signal: AbortSignal },
) => Promise<void> | void;

export interface IntentPrefetchControllerOptions {
  readonly delayMs?: number;
  readonly maxSlots?: number;
  readonly prefetch: ThreadIntentPrefetcher;
}

export interface IntentPrefetchControllerState {
  readonly pendingKeys: ReadonlyArray<string>;
  readonly inFlightKeys: ReadonlyArray<string>;
  readonly prefetchedKeys: ReadonlyArray<string>;
}

export interface IntentPrefetchController {
  readonly schedule: (threadRef: ScopedThreadRef) => void;
  readonly cancel: (threadRef: ScopedThreadRef) => void;
  readonly triggerNow: (threadRef: ScopedThreadRef) => void;
  readonly getState: () => IntentPrefetchControllerState;
  readonly dispose: () => void;
}

/**
 * Coordinates debounced read-only thread snapshot prefetches with bounded slots
 * and in-flight deduplication. Never opens a WebSocket subscription.
 */
export function createIntentPrefetchController(
  options: IntentPrefetchControllerOptions,
): IntentPrefetchController {
  const delayMs = Math.max(0, options.delayMs ?? THREAD_INTENT_PREFETCH_DELAY_MS);
  const maxSlots = Math.max(1, options.maxSlots ?? THREAD_INTENT_PREFETCH_MAX_SLOTS);
  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  const inFlight = new Map<string, AbortController>();
  const prefetched = new Map<string, true>();

  const evictPrefetchedOverflow = () => {
    while (prefetched.size > maxSlots) {
      const oldest = prefetched.keys().next().value;
      if (oldest === undefined) break;
      prefetched.delete(oldest);
    }
  };

  const touchPrefetched = (key: string) => {
    prefetched.delete(key);
    prefetched.set(key, true);
    evictPrefetchedOverflow();
  };

  const evictInFlightOverflow = () => {
    while (inFlight.size >= maxSlots) {
      const oldestKey = inFlight.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestController = inFlight.get(oldestKey);
      inFlight.delete(oldestKey);
      oldestController?.abort();
    }
  };

  const startPrefetch = (threadRef: ScopedThreadRef) => {
    const key = scopedThreadKey(threadRef);
    if (inFlight.has(key)) return;
    if (prefetched.has(key)) {
      touchPrefetched(key);
      return;
    }

    evictInFlightOverflow();
    const abortController = new AbortController();
    inFlight.set(key, abortController);

    let result: Promise<void> | void;
    try {
      result = options.prefetch(threadRef, { signal: abortController.signal });
    } catch {
      if (inFlight.get(key) === abortController) inFlight.delete(key);
      return;
    }

    const finishSuccess = () => {
      if (inFlight.get(key) === abortController) inFlight.delete(key);
      if (!abortController.signal.aborted) touchPrefetched(key);
    };
    const finishFailure = () => {
      if (inFlight.get(key) === abortController) inFlight.delete(key);
    };

    if (result !== undefined && typeof (result as PromiseLike<void>).then === "function") {
      void (result as PromiseLike<void>).then(finishSuccess, finishFailure);
    } else {
      finishSuccess();
    }
  };

  const cancel = (threadRef: ScopedThreadRef) => {
    const key = scopedThreadKey(threadRef);
    const timer = pending.get(key);
    if (timer === undefined) return;
    clearTimeout(timer);
    pending.delete(key);
  };

  const schedule = (threadRef: ScopedThreadRef) => {
    const key = scopedThreadKey(threadRef);
    if (inFlight.has(key)) return;
    if (prefetched.has(key)) {
      touchPrefetched(key);
      return;
    }
    if (pending.has(key)) return;
    const timer = setTimeout(() => {
      pending.delete(key);
      startPrefetch(threadRef);
    }, delayMs);
    pending.set(key, timer);
  };

  const triggerNow = (threadRef: ScopedThreadRef) => {
    cancel(threadRef);
    startPrefetch(threadRef);
  };

  const getState = (): IntentPrefetchControllerState => ({
    pendingKeys: [...pending.keys()],
    inFlightKeys: [...inFlight.keys()],
    prefetchedKeys: [...prefetched.keys()],
  });

  const dispose = () => {
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
    for (const controller of inFlight.values()) controller.abort();
    inFlight.clear();
    prefetched.clear();
  };

  return { schedule, cancel, triggerNow, getState, dispose };
}

let readOnlyHttpSnapshotCommand:
  | ReturnType<
      typeof createRuntimeCommand<
        ThreadSnapshotLoader,
        unknown,
        { readonly prepared: PreparedConnection; readonly threadId: ThreadId },
        unknown,
        never
      >
    >
  | undefined;

async function defaultReadOnlyHttpPrefetch(
  threadRef: ScopedThreadRef,
  options: { readonly signal: AbortSignal },
): Promise<void> {
  const prepared = readPreparedConnection(threadRef.environmentId);
  if (prepared === null || options.signal.aborted) return;
  const command = (readOnlyHttpSnapshotCommand ??= createRuntimeCommand(connectionAtomRuntime, {
    label: "web:thread-intent-prefetch-http",
    execute: (input) =>
      Effect.flatMap(ThreadSnapshotLoader, (loader) => loader.load(input.prepared, input.threadId)),
  }));
  await runAtomCommand(
    appAtomRegistry,
    command,
    { prepared, threadId: threadRef.threadId },
    {
      label: "web:thread-intent-prefetch-http",
      reportFailure: false,
      reportDefect: false,
      signal: options.signal,
    },
  );
}

let registeredPrefetcher: ThreadIntentPrefetcher | null = null;

const sharedController = createIntentPrefetchController({
  delayMs: THREAD_INTENT_PREFETCH_DELAY_MS,
  maxSlots: THREAD_INTENT_PREFETCH_MAX_SLOTS,
  prefetch: (threadRef, options) => {
    const prefetcher = registeredPrefetcher ?? defaultReadOnlyHttpPrefetch;
    return prefetcher(threadRef, options);
  },
});

/**
 * Registers a custom read-only HTTP prefetcher (such as the client-runtime LRU
 * `prefetchSnapshot` adapter). Returns a disposer that restores the default.
 */
export function registerThreadIntentPrefetcher(
  prefetcher: ThreadIntentPrefetcher | null,
): () => void {
  registeredPrefetcher = prefetcher;
  sharedController.dispose();
  return () => {
    if (registeredPrefetcher === prefetcher) {
      registeredPrefetcher = null;
      sharedController.dispose();
    }
  };
}

export function scheduleThreadIntentPrefetch(threadRef: ScopedThreadRef): void {
  sharedController.schedule(threadRef);
}

export function cancelThreadIntentPrefetch(threadRef: ScopedThreadRef): void {
  sharedController.cancel(threadRef);
}

export function triggerThreadIntentPrefetch(threadRef: ScopedThreadRef): void {
  sharedController.triggerNow(threadRef);
}

export function getThreadIntentPrefetchState(): IntentPrefetchControllerState {
  return sharedController.getState();
}

export function resetThreadIntentPrefetch(): void {
  sharedController.dispose();
}
