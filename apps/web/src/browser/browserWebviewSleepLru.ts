import { useEffect, useRef } from "react";
import { create } from "zustand";

export const BROWSER_WEBVIEW_MAX_LIVE = 3;
export const BROWSER_WEBVIEW_IDLE_SLEEP_MS = 5 * 60_000;
export const BROWSER_WEBVIEW_HOVER_WAKE_DELAY_MS = 120;

export interface BrowserWebviewProtectionFlags {
  readonly visible: boolean;
  readonly pictureInPicture: boolean;
  readonly audible: boolean;
  readonly recording: boolean;
  readonly agentControlled: boolean;
}

export interface BrowserWebviewSessionCandidate extends BrowserWebviewProtectionFlags {
  readonly runtimeTabId: string;
  /** Tie-breaker when multiple brand-new sessions appear in the same reconciliation pass. */
  readonly initialPriorityAtMs?: number;
}

export interface BrowserWebviewSleepPolicy {
  readonly maxLive?: number;
  readonly idleSleepMs?: number;
}

export interface BrowserWebviewLruEntry {
  readonly runtimeTabId: string;
  readonly live: boolean;
  readonly lastActiveAt: number;
  readonly lastTouchSeq: number;
  readonly protected: boolean;
}

export interface BrowserWebviewSleepLruState {
  readonly entries: ReadonlyMap<string, BrowserWebviewLruEntry>;
  readonly touchSeq: number;
}

export const INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE: BrowserWebviewSleepLruState = {
  entries: new Map(),
  touchSeq: 0,
};

interface ResolvedPolicy {
  readonly maxLive: number;
  readonly idleSleepMs: number;
}

function resolvePolicy(policy?: BrowserWebviewSleepPolicy): ResolvedPolicy {
  return {
    maxLive: Math.max(1, policy?.maxLive ?? BROWSER_WEBVIEW_MAX_LIVE),
    idleSleepMs: Math.max(0, policy?.idleSleepMs ?? BROWSER_WEBVIEW_IDLE_SLEEP_MS),
  };
}

/** Sessions matching any active/media/agent guard must never be slept or discarded. */
export function isBrowserWebviewProtected(flags: BrowserWebviewProtectionFlags): boolean {
  return (
    flags.visible ||
    flags.pictureInPicture ||
    flags.audible ||
    flags.recording ||
    flags.agentControlled
  );
}

function compareEvictionOrder(left: BrowserWebviewLruEntry, right: BrowserWebviewLruEntry): number {
  if (left.lastActiveAt !== right.lastActiveAt) return left.lastActiveAt - right.lastActiveAt;
  if (left.lastTouchSeq !== right.lastTouchSeq) return left.lastTouchSeq - right.lastTouchSeq;
  return left.runtimeTabId < right.runtimeTabId
    ? -1
    : left.runtimeTabId > right.runtimeTabId
      ? 1
      : 0;
}

function enforceMaxLiveLimit(
  entries: Map<string, BrowserWebviewLruEntry>,
  maxLive: number,
): boolean {
  let liveCount = 0;
  const evictable: BrowserWebviewLruEntry[] = [];
  for (const entry of entries.values()) {
    if (!entry.live) continue;
    liveCount += 1;
    if (!entry.protected) evictable.push(entry);
  }
  const excess = liveCount - maxLive;
  if (excess <= 0 || evictable.length === 0) return false;

  evictable.sort(compareEvictionOrder);
  const toSleep = Math.min(excess, evictable.length);
  for (let index = 0; index < toSleep; index += 1) {
    const victim = evictable[index]!;
    entries.set(victim.runtimeTabId, { ...victim, live: false });
  }
  return toSleep > 0;
}

/** Reconciles the current preview sessions against the 3-live LRU and 5-minute idle sleep policy. */
export function reconcileBrowserWebviewSleepLru(
  state: BrowserWebviewSleepLruState,
  candidates: ReadonlyArray<BrowserWebviewSessionCandidate>,
  now: number,
  policy?: BrowserWebviewSleepPolicy,
): BrowserWebviewSleepLruState {
  const { maxLive, idleSleepMs } = resolvePolicy(policy);
  const nextEntries = new Map<string, BrowserWebviewLruEntry>();
  let nextTouchSeq = state.touchSeq;
  let changed = candidates.length !== state.entries.size;

  const newCandidates: BrowserWebviewSessionCandidate[] = [];
  const existingCandidates: BrowserWebviewSessionCandidate[] = [];
  for (const candidate of candidates) {
    if (state.entries.has(candidate.runtimeTabId)) existingCandidates.push(candidate);
    else newCandidates.push(candidate);
  }

  // Assign ascending touch sequences to newly discovered sessions by updatedAt so the most
  // recently active tabs win live slots when a window restores more than `maxLive` sessions.
  newCandidates.sort((left, right) => {
    const leftPriority = left.initialPriorityAtMs ?? 0;
    const rightPriority = right.initialPriorityAtMs ?? 0;
    if (leftPriority !== rightPriority) return leftPriority - rightPriority;
    return left.runtimeTabId < right.runtimeTabId
      ? -1
      : left.runtimeTabId > right.runtimeTabId
        ? 1
        : 0;
  });

  for (const candidate of existingCandidates) {
    const previous = state.entries.get(candidate.runtimeTabId)!;
    const isProtected = isBrowserWebviewProtected(candidate);
    if (isProtected) {
      if (!previous.protected || !previous.live) {
        nextTouchSeq += 1;
        nextEntries.set(candidate.runtimeTabId, {
          runtimeTabId: candidate.runtimeTabId,
          live: true,
          lastActiveAt: now,
          lastTouchSeq: nextTouchSeq,
          protected: true,
        });
        changed = true;
      } else {
        nextEntries.set(candidate.runtimeTabId, previous);
      }
      continue;
    }

    if (previous.protected) {
      // Protection just ended; start the idle countdown from this transition.
      nextTouchSeq += 1;
      nextEntries.set(candidate.runtimeTabId, {
        runtimeTabId: candidate.runtimeTabId,
        live: previous.live,
        lastActiveAt: now,
        lastTouchSeq: nextTouchSeq,
        protected: false,
      });
      changed = true;
      continue;
    }

    if (previous.live && now - previous.lastActiveAt >= idleSleepMs) {
      nextEntries.set(candidate.runtimeTabId, {
        ...previous,
        live: false,
      });
      changed = true;
      continue;
    }

    nextEntries.set(candidate.runtimeTabId, previous);
  }

  for (const candidate of newCandidates) {
    nextTouchSeq += 1;
    nextEntries.set(candidate.runtimeTabId, {
      runtimeTabId: candidate.runtimeTabId,
      live: true,
      lastActiveAt: now,
      lastTouchSeq: nextTouchSeq,
      protected: isBrowserWebviewProtected(candidate),
    });
    changed = true;
  }

  if (enforceMaxLiveLimit(nextEntries, maxLive)) {
    changed = true;
  }

  if (!changed) return state;
  return {
    entries: nextEntries,
    touchSeq: nextTouchSeq,
  };
}

/** Preemptively wakes a sleeping webview (or refreshes an already-live one as MRU). */
export function wakeBrowserWebviewInLru(
  state: BrowserWebviewSleepLruState,
  runtimeTabId: string,
  now: number,
  policy?: BrowserWebviewSleepPolicy,
): BrowserWebviewSleepLruState {
  const existing = state.entries.get(runtimeTabId);
  if (!existing) return state;

  const { maxLive } = resolvePolicy(policy);
  const nextEntries = new Map(state.entries);
  const nextTouchSeq = state.touchSeq + 1;
  nextEntries.set(runtimeTabId, {
    ...existing,
    live: true,
    lastActiveAt: now,
    lastTouchSeq: nextTouchSeq,
  });
  enforceMaxLiveLimit(nextEntries, maxLive);

  return {
    entries: nextEntries,
    touchSeq: nextTouchSeq,
  };
}

/** Returns the earliest timestamp when a live unprotected webview will sleep, or null if none. */
export function nextBrowserWebviewSleepAt(
  state: BrowserWebviewSleepLruState,
  policy?: BrowserWebviewSleepPolicy,
): number | null {
  const { idleSleepMs } = resolvePolicy(policy);
  let earliest: number | null = null;
  for (const entry of state.entries.values()) {
    if (!entry.live || entry.protected) continue;
    const sleepAt = entry.lastActiveAt + idleSleepMs;
    if (earliest === null || sleepAt < earliest) earliest = sleepAt;
  }
  return earliest;
}

export function isBrowserWebviewLive(
  state: BrowserWebviewSleepLruState,
  runtimeTabId: string,
): boolean {
  return state.entries.get(runtimeTabId)?.live ?? false;
}

export function listLiveBrowserWebviewIds(
  state: BrowserWebviewSleepLruState,
): ReadonlyArray<string> {
  const ids: string[] = [];
  for (const entry of state.entries.values()) {
    if (entry.live) ids.push(entry.runtimeTabId);
  }
  return ids;
}

/**
 * Pure render-time projection of which sessions should be mounted right now, without reading wall
 * clock time. Protected sessions mount immediately on the same render frame they become active.
 */
export function resolveMountedBrowserWebviewIds(
  state: BrowserWebviewSleepLruState,
  candidates: ReadonlyArray<BrowserWebviewSessionCandidate>,
  policy?: BrowserWebviewSleepPolicy,
): ReadonlySet<string> {
  const { maxLive } = resolvePolicy(policy);
  const mounted = new Set<string>();
  const newUnprotected: BrowserWebviewSessionCandidate[] = [];

  for (const candidate of candidates) {
    const existing = state.entries.get(candidate.runtimeTabId);
    const isProtected = isBrowserWebviewProtected(candidate);
    if (isProtected) {
      mounted.add(candidate.runtimeTabId);
      continue;
    }
    if (existing !== undefined) {
      if (existing.live) mounted.add(candidate.runtimeTabId);
      continue;
    }
    newUnprotected.push(candidate);
  }

  const remainingSlots = Math.max(0, maxLive - mounted.size);
  if (remainingSlots > 0 && newUnprotected.length > 0) {
    newUnprotected.sort((left, right) => {
      const leftPriority = left.initialPriorityAtMs ?? 0;
      const rightPriority = right.initialPriorityAtMs ?? 0;
      if (leftPriority !== rightPriority) return rightPriority - leftPriority;
      return left.runtimeTabId < right.runtimeTabId
        ? 1
        : left.runtimeTabId > right.runtimeTabId
          ? -1
          : 0;
    });
    for (let index = 0; index < Math.min(remainingSlots, newUnprotected.length); index += 1) {
      mounted.add(newUnprotected[index]!.runtimeTabId);
    }
  }

  return mounted;
}

interface BrowserWebviewSleepStoreState {
  readonly lruState: BrowserWebviewSleepLruState;
  readonly policy: ResolvedPolicy;
  readonly syncCandidates: (
    candidates: ReadonlyArray<BrowserWebviewSessionCandidate>,
    now?: number,
  ) => void;
  readonly wakeTab: (runtimeTabId: string, now?: number) => void;
  readonly sweepExpired: (now?: number) => void;
  readonly reset: (policy?: BrowserWebviewSleepPolicy) => void;
}

let sleepSweepTimer: ReturnType<typeof setTimeout> | null = null;
let latestCandidates: ReadonlyArray<BrowserWebviewSessionCandidate> = [];

function clearSleepSweepTimer(): void {
  if (sleepSweepTimer === null) return;
  clearTimeout(sleepSweepTimer);
  sleepSweepTimer = null;
}

function scheduleSleepSweep(
  lruState: BrowserWebviewSleepLruState,
  policy: ResolvedPolicy,
  now: number,
  onSweep: () => void,
): void {
  clearSleepSweepTimer();
  const nextAt = nextBrowserWebviewSleepAt(lruState, policy);
  if (nextAt === null) return;
  const delayMs = Math.max(0, nextAt - now);
  sleepSweepTimer = setTimeout(() => {
    sleepSweepTimer = null;
    onSweep();
  }, delayMs);
}

export const useBrowserWebviewSleepStore = create<BrowserWebviewSleepStoreState>()((set, get) => ({
  lruState: INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
  policy: resolvePolicy(),
  syncCandidates: (candidates, now = Date.now()) => {
    latestCandidates = candidates;
    const { lruState, policy, sweepExpired } = get();
    const nextState = reconcileBrowserWebviewSleepLru(lruState, candidates, now, policy);
    scheduleSleepSweep(nextState, policy, now, () => sweepExpired());
    if (nextState !== lruState) {
      set({ lruState: nextState });
    }
  },
  wakeTab: (runtimeTabId, now = Date.now()) => {
    const { lruState, policy, sweepExpired } = get();
    const nextState = wakeBrowserWebviewInLru(lruState, runtimeTabId, now, policy);
    scheduleSleepSweep(nextState, policy, now, () => sweepExpired());
    if (nextState !== lruState) {
      set({ lruState: nextState });
    }
  },
  sweepExpired: (now = Date.now()) => {
    const { lruState, policy, sweepExpired } = get();
    const nextState = reconcileBrowserWebviewSleepLru(lruState, latestCandidates, now, policy);
    scheduleSleepSweep(nextState, policy, now, () => sweepExpired());
    if (nextState !== lruState) {
      set({ lruState: nextState });
    }
  },
  reset: (policy) => {
    clearSleepSweepTimer();
    latestCandidates = [];
    set({
      lruState: INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
      policy: resolvePolicy(policy),
    });
  },
}));

/** Immediately wakes a sleeping hosted webview if the host tracks it. */
export function requestBrowserWebviewWake(runtimeTabId: string): void {
  useBrowserWebviewSleepStore.getState().wakeTab(runtimeTabId);
}

export interface BrowserWebviewHoverWakeController {
  readonly schedule: (runtimeTabId: string) => void;
  readonly cancel: (runtimeTabId?: string) => void;
  readonly dispose: () => void;
}

/** Debounces pointer/focus hover intents for 120ms before preemptively waking a sleeping webview. */
export function createBrowserWebviewHoverWakeController(options?: {
  readonly delayMs?: number;
  readonly onWake?: (runtimeTabId: string) => void;
}): BrowserWebviewHoverWakeController {
  const delayMs = Math.max(0, options?.delayMs ?? BROWSER_WEBVIEW_HOVER_WAKE_DELAY_MS);
  const onWake = options?.onWake ?? requestBrowserWebviewWake;
  let pendingTabId: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearPending = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingTabId = null;
  };

  return {
    schedule: (runtimeTabId) => {
      if (pendingTabId === runtimeTabId && timer !== null) return;
      clearPending();
      pendingTabId = runtimeTabId;
      timer = setTimeout(() => {
        const target = pendingTabId;
        timer = null;
        pendingTabId = null;
        if (target !== null) onWake(target);
      }, delayMs);
    },
    cancel: (runtimeTabId) => {
      if (runtimeTabId !== undefined && pendingTabId !== runtimeTabId) return;
      clearPending();
    },
    dispose: clearPending,
  };
}

/** React hook that preemptively wakes a sleeping webview after a 120ms hover or focus intent. */
export function useBrowserWebviewHoverWake(
  runtimeTabId: string | null,
  options?: {
    readonly enabled?: boolean;
    readonly delayMs?: number;
  },
): {
  readonly onPointerEnter: () => void;
  readonly onPointerLeave: () => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
  readonly cancel: () => void;
} {
  const enabled = options?.enabled ?? true;
  const delayMs = options?.delayMs ?? BROWSER_WEBVIEW_HOVER_WAKE_DELAY_MS;
  const controllerRef = useRef<BrowserWebviewHoverWakeController | null>(null);

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- manages the 120ms hover wake timer lifecycle across delay changes
  useEffect(() => {
    const controller = createBrowserWebviewHoverWakeController({ delayMs });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [delayMs]);

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- cancels any pending hover wake timer when the hook switches tabs
  useEffect(
    () => () => {
      if (runtimeTabId !== null) controllerRef.current?.cancel(runtimeTabId);
    },
    [runtimeTabId],
  );

  const schedule = () => {
    if (!enabled || runtimeTabId === null) return;
    controllerRef.current?.schedule(runtimeTabId);
  };

  const cancel = () => {
    controllerRef.current?.cancel();
  };

  return {
    onPointerEnter: schedule,
    onPointerLeave: cancel,
    onFocus: schedule,
    onBlur: cancel,
    cancel,
  };
}

export function resetBrowserWebviewSleepLruForTests(policy?: BrowserWebviewSleepPolicy): void {
  useBrowserWebviewSleepStore.getState().reset(policy);
}
