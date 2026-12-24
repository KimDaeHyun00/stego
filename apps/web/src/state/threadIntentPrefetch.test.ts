import { scopedThreadKey } from "@stego-dev/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@stego-dev/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const registryState = vi.hoisted(() => ({
  mount: vi.fn(() => vi.fn()),
}));

vi.mock("~/rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: vi.fn(),
    mount: registryState.mount,
  },
}));
vi.mock("~/state/session", () => ({
  readPreparedConnection: vi.fn(() => null),
}));
vi.mock("~/connection/runtime", () => ({
  connectionAtomRuntime: {},
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useEffect: vi.fn(),
}));

import {
  cancelThreadIntentPrefetch,
  createIntentPrefetchController,
  getThreadIntentPrefetchState,
  registerThreadIntentPrefetcher,
  resetThreadIntentPrefetch,
  scheduleThreadIntentPrefetch,
  THREAD_INTENT_PREFETCH_DELAY_MS,
  THREAD_INTENT_PREFETCH_MAX_SLOTS,
  triggerThreadIntentPrefetch,
} from "./threadIntentPrefetch";
import { useThreadIntentPrefetch } from "~/components/sidebar/useThreadIntentPrefetch";

const environmentId = EnvironmentId.make("env-intent");
const threadRef = (id: string): ScopedThreadRef => ({
  environmentId,
  threadId: ThreadId.make(id),
});

function deferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("threadIntentPrefetch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    registryState.mount.mockClear();
    resetThreadIntentPrefetch();
  });

  afterEach(() => {
    resetThreadIntentPrefetch();
    vi.useRealTimers();
  });

  it("debounces scheduled prefetches by 80ms", () => {
    const prefetch = vi.fn();
    const controller = createIntentPrefetchController({ prefetch });
    const target = threadRef("thread-1");

    controller.schedule(target);
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS - 1);
    expect(prefetch).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledWith(target, { signal: expect.any(AbortSignal) });
    expect(controller.getState().prefetchedKeys).toEqual([scopedThreadKey(target)]);
    controller.dispose();
  });

  it("cancels the pending timer immediately on pointerleave / cancel", () => {
    const prefetch = vi.fn();
    const controller = createIntentPrefetchController({ prefetch });
    const target = threadRef("thread-cancel");

    controller.schedule(target);
    vi.advanceTimersByTime(40);
    controller.cancel(target);
    vi.advanceTimersByTime(200);

    expect(prefetch).not.toHaveBeenCalled();
    expect(controller.getState()).toEqual({
      pendingKeys: [],
      inFlightKeys: [],
      prefetchedKeys: [],
    });
    controller.dispose();
  });

  it("deduplicates concurrent in-flight requests and already-prefetched threads", async () => {
    const first = deferred();
    const prefetch = vi.fn(() => first.promise);
    const controller = createIntentPrefetchController({ prefetch });
    const target = threadRef("thread-dedup");

    controller.schedule(target);
    controller.schedule(target);
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS);
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(controller.getState().inFlightKeys).toEqual([scopedThreadKey(target)]);

    // Repeating schedule or triggerNow while in-flight must not issue a second fetch.
    controller.schedule(target);
    controller.triggerNow(target);
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS);
    expect(prefetch).toHaveBeenCalledTimes(1);

    first.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Already within the bounded prefetched LRU slots: skip duplicate fetch.
    controller.schedule(target);
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS);
    expect(prefetch).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("enforces the 2-slot bound for both in-flight and completed prefetches", async () => {
    const signals: Array<AbortSignal> = [];
    const gates = [deferred(), deferred(), deferred()];
    let callIndex = 0;
    const prefetch = vi.fn((_ref: ScopedThreadRef, options: { readonly signal: AbortSignal }) => {
      signals.push(options.signal);
      return gates[callIndex++]!.promise;
    });
    const controller = createIntentPrefetchController({
      prefetch,
      maxSlots: THREAD_INTENT_PREFETCH_MAX_SLOTS,
    });
    const t1 = threadRef("t-1");
    const t2 = threadRef("t-2");
    const t3 = threadRef("t-3");

    controller.triggerNow(t1);
    controller.triggerNow(t2);
    expect(controller.getState().inFlightKeys).toEqual([scopedThreadKey(t1), scopedThreadKey(t2)]);
    expect(signals[0]?.aborted).toBe(false);

    // Starting a 3rd in-flight request aborts the oldest slot to stay within 2 slots.
    controller.triggerNow(t3);
    expect(signals[0]?.aborted).toBe(true);
    expect(controller.getState().inFlightKeys).toEqual([scopedThreadKey(t2), scopedThreadKey(t3)]);

    gates[0]!.resolve();
    gates[1]!.resolve();
    gates[2]!.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Aborted t1 was not cached; t2 and t3 occupy the 2 bounded slots.
    expect(controller.getState().prefetchedKeys).toEqual([
      scopedThreadKey(t2),
      scopedThreadKey(t3),
    ]);

    // Completing another prefetch evicts the oldest completed slot (t2).
    const t4 = threadRef("t-4");
    const gate4 = deferred();
    gates.push(gate4);
    controller.triggerNow(t4);
    gate4.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.getState().prefetchedKeys).toEqual([
      scopedThreadKey(t3),
      scopedThreadKey(t4),
    ]);
    controller.dispose();
  });

  it("allows retries when a previous prefetch failed", async () => {
    const first = deferred();
    const second = deferred();
    const prefetch = vi
      .fn<() => Promise<void>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const controller = createIntentPrefetchController({ prefetch });
    const target = threadRef("thread-retry");

    controller.triggerNow(target);
    first.reject(new Error("transient network failure"));
    await Promise.resolve();
    await Promise.resolve();

    expect(controller.getState().prefetchedKeys).toEqual([]);
    controller.triggerNow(target);
    expect(prefetch).toHaveBeenCalledTimes(2);
    second.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.getState().prefetchedKeys).toEqual([scopedThreadKey(target)]);
    controller.dispose();
  });

  it("routes useThreadIntentPrefetch hover/focus/pointerdown through the registered read-only HTTP prefetcher without opening WebSocket subscriptions", () => {
    const customPrefetch = vi.fn();
    const dispose = registerThreadIntentPrefetcher(customPrefetch);
    const target = threadRef("thread-row");
    const handlers = useThreadIntentPrefetch(target);

    // Non-mouse pointer enter is ignored.
    handlers.onPointerEnter({ pointerType: "touch" } as never);
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS);
    expect(customPrefetch).not.toHaveBeenCalled();

    // Mouse pointer enter schedules 80ms debounce, pointerleave cancels it.
    handlers.onPointerEnter({ pointerType: "mouse" } as never);
    vi.advanceTimersByTime(50);
    handlers.onPointerLeave();
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS);
    expect(customPrefetch).not.toHaveBeenCalled();

    // Focus schedules 80ms debounce and blur cancels it.
    handlers.onFocus();
    vi.advanceTimersByTime(50);
    handlers.onBlur();
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS);
    expect(customPrefetch).not.toHaveBeenCalled();

    // Resting focus past 80ms fires read-only prefetch once.
    handlers.onFocus();
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS);
    expect(customPrefetch).toHaveBeenCalledTimes(1);
    expect(customPrefetch).toHaveBeenCalledWith(target, { signal: expect.any(AbortSignal) });

    // PointerDown on a fresh thread triggers immediately without opening any WS subscription.
    const secondTarget = threadRef("thread-row-2");
    useThreadIntentPrefetch(secondTarget).onPointerDown();
    expect(customPrefetch).toHaveBeenCalledTimes(2);
    expect(getThreadIntentPrefetchState().prefetchedKeys).toEqual([
      scopedThreadKey(target),
      scopedThreadKey(secondTarget),
    ]);

    // Red-team guard: zero WebSocket subscription atom mounts occurred.
    expect(registryState.mount).not.toHaveBeenCalled();

    // Direct controller helper exports cancel cleanly as well.
    const thirdTarget = threadRef("thread-row-3");
    scheduleThreadIntentPrefetch(thirdTarget);
    cancelThreadIntentPrefetch(thirdTarget);
    vi.advanceTimersByTime(THREAD_INTENT_PREFETCH_DELAY_MS);
    expect(customPrefetch).toHaveBeenCalledTimes(2);

    triggerThreadIntentPrefetch(thirdTarget);
    expect(customPrefetch).toHaveBeenCalledTimes(3);
    expect(registryState.mount).not.toHaveBeenCalled();

    dispose();
  });
});
