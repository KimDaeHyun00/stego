import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  BROWSER_WEBVIEW_HOVER_WAKE_DELAY_MS,
  BROWSER_WEBVIEW_IDLE_SLEEP_MS,
  BROWSER_WEBVIEW_MAX_LIVE,
  type BrowserWebviewSessionCandidate,
  createBrowserWebviewHoverWakeController,
  INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
  isBrowserWebviewLive,
  isBrowserWebviewProtected,
  listLiveBrowserWebviewIds,
  nextBrowserWebviewSleepAt,
  reconcileBrowserWebviewSleepLru,
  requestBrowserWebviewWake,
  resetBrowserWebviewSleepLruForTests,
  resolveMountedBrowserWebviewIds,
  useBrowserWebviewSleepStore,
  wakeBrowserWebviewInLru,
} from "./browserWebviewSleepLru";

const BASE_TIME = 1_000_000;

function candidate(
  runtimeTabId: string,
  overrides: Partial<Omit<BrowserWebviewSessionCandidate, "runtimeTabId">> = {},
): BrowserWebviewSessionCandidate {
  return {
    runtimeTabId,
    visible: false,
    pictureInPicture: false,
    audible: false,
    recording: false,
    agentControlled: false,
    ...overrides,
  };
}

describe("browserWebviewSleepLru", () => {
  afterEach(() => {
    resetBrowserWebviewSleepLruForTests();
    vi.useRealTimers();
  });

  it("exposes default 3-live LRU, 5-minute idle sleep, and 120ms hover wake constants", () => {
    expect(BROWSER_WEBVIEW_MAX_LIVE).toBe(3);
    expect(BROWSER_WEBVIEW_IDLE_SLEEP_MS).toBe(5 * 60_000);
    expect(BROWSER_WEBVIEW_HOVER_WAKE_DELAY_MS).toBe(120);
  });

  it("recognizes every never-sleep protection condition", () => {
    expect(isBrowserWebviewProtected(candidate("t"))).toBe(false);
    expect(isBrowserWebviewProtected(candidate("t", { visible: true }))).toBe(true);
    expect(isBrowserWebviewProtected(candidate("t", { pictureInPicture: true }))).toBe(true);
    expect(isBrowserWebviewProtected(candidate("t", { audible: true }))).toBe(true);
    expect(isBrowserWebviewProtected(candidate("t", { recording: true }))).toBe(true);
    expect(isBrowserWebviewProtected(candidate("t", { agentControlled: true }))).toBe(true);
  });

  it("keeps at most 3 live sessions by sleeping the least recently active unprotected tab", () => {
    let state = reconcileBrowserWebviewSleepLru(
      INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
      [candidate("tab_1", { visible: true })],
      BASE_TIME,
    );
    state = reconcileBrowserWebviewSleepLru(
      state,
      [candidate("tab_1"), candidate("tab_2", { visible: true })],
      BASE_TIME + 1_000,
    );
    state = reconcileBrowserWebviewSleepLru(
      state,
      [candidate("tab_1"), candidate("tab_2"), candidate("tab_3", { visible: true })],
      BASE_TIME + 2_000,
    );
    expect(listLiveBrowserWebviewIds(state).toSorted()).toEqual(["tab_1", "tab_2", "tab_3"]);

    // Opening a 4th tab evicts tab_1 (oldest unprotected), leaving tab_2, tab_3, tab_4 live.
    state = reconcileBrowserWebviewSleepLru(
      state,
      [
        candidate("tab_1"),
        candidate("tab_2"),
        candidate("tab_3"),
        candidate("tab_4", { visible: true }),
      ],
      BASE_TIME + 3_000,
    );
    expect(isBrowserWebviewLive(state, "tab_1")).toBe(false);
    expect(listLiveBrowserWebviewIds(state).toSorted()).toEqual(["tab_2", "tab_3", "tab_4"]);

    // Returning to tab_1 immediately wakes it and sleeps tab_2 (now oldest unprotected).
    state = reconcileBrowserWebviewSleepLru(
      state,
      [
        candidate("tab_1", { visible: true }),
        candidate("tab_2"),
        candidate("tab_3"),
        candidate("tab_4"),
      ],
      BASE_TIME + 4_000,
    );
    expect(isBrowserWebviewLive(state, "tab_1")).toBe(true);
    expect(isBrowserWebviewLive(state, "tab_2")).toBe(false);
    expect(listLiveBrowserWebviewIds(state).toSorted()).toEqual(["tab_1", "tab_3", "tab_4"]);
  });

  it("sleeps unprotected sessions after 5 minutes of inactivity and computes next sleep deadline", () => {
    let state = reconcileBrowserWebviewSleepLru(
      INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
      [candidate("tab_1", { visible: true }), candidate("tab_2")],
      BASE_TIME,
    );
    expect(nextBrowserWebviewSleepAt(state)).toBe(BASE_TIME + BROWSER_WEBVIEW_IDLE_SLEEP_MS);

    // Just before 5 minutes, tab_2 remains live.
    state = reconcileBrowserWebviewSleepLru(
      state,
      [candidate("tab_1", { visible: true }), candidate("tab_2")],
      BASE_TIME + BROWSER_WEBVIEW_IDLE_SLEEP_MS - 1,
    );
    expect(isBrowserWebviewLive(state, "tab_2")).toBe(true);

    // At 5 minutes, tab_2 sleeps while visible tab_1 stays live forever.
    state = reconcileBrowserWebviewSleepLru(
      state,
      [candidate("tab_1", { visible: true }), candidate("tab_2")],
      BASE_TIME + BROWSER_WEBVIEW_IDLE_SLEEP_MS,
    );
    expect(isBrowserWebviewLive(state, "tab_1")).toBe(true);
    expect(isBrowserWebviewLive(state, "tab_2")).toBe(false);
    expect(nextBrowserWebviewSleepAt(state)).toBeNull();
  });

  it("never sleeps visible, PiP, audible, recording, or agent-controlled tabs past limits or TTL", () => {
    const protectedCandidates = [
      candidate("tab_visible", { visible: true }),
      candidate("tab_pip", { pictureInPicture: true }),
      candidate("tab_audio", { audible: true }),
      candidate("tab_recording", { recording: true }),
      candidate("tab_agent", { agentControlled: true }),
    ];

    let state = reconcileBrowserWebviewSleepLru(
      INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
      [...protectedCandidates, candidate("tab_bg")],
      BASE_TIME,
    );
    // All 5 protected tabs stay live (even above maxLive=3), while the 1 unprotected background tab sleeps.
    expect(listLiveBrowserWebviewIds(state).toSorted()).toEqual([
      "tab_agent",
      "tab_audio",
      "tab_pip",
      "tab_recording",
      "tab_visible",
    ]);
    expect(isBrowserWebviewLive(state, "tab_bg")).toBe(false);

    // Even 1 hour later, all 5 protected tabs remain live.
    state = reconcileBrowserWebviewSleepLru(
      state,
      [...protectedCandidates, candidate("tab_bg")],
      BASE_TIME + 60 * 60_000,
    );
    expect(listLiveBrowserWebviewIds(state)).toHaveLength(5);
    expect(nextBrowserWebviewSleepAt(state)).toBeNull();

    // Once audio stops, its 5-minute idle countdown begins from the transition moment.
    const audioStoppedAt = BASE_TIME + 60 * 60_000;
    const afterAudioStops = protectedCandidates.map((entry) =>
      entry.runtimeTabId === "tab_audio" ? candidate("tab_audio") : entry,
    );
    state = reconcileBrowserWebviewSleepLru(state, afterAudioStops, audioStoppedAt, { maxLive: 6 });
    expect(isBrowserWebviewLive(state, "tab_audio")).toBe(true);
    expect(nextBrowserWebviewSleepAt(state)).toBe(audioStoppedAt + BROWSER_WEBVIEW_IDLE_SLEEP_MS);

    state = reconcileBrowserWebviewSleepLru(
      state,
      afterAudioStops,
      audioStoppedAt + BROWSER_WEBVIEW_IDLE_SLEEP_MS,
      { maxLive: 6 },
    );
    expect(isBrowserWebviewLive(state, "tab_audio")).toBe(false);
  });

  it("supports preemptive wake and evicts the oldest unprotected peer to respect maxLive", () => {
    let state = reconcileBrowserWebviewSleepLru(
      INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
      [
        candidate("tab_1", { initialPriorityAtMs: 1 }),
        candidate("tab_2", { initialPriorityAtMs: 2 }),
      ],
      BASE_TIME,
    );
    state = reconcileBrowserWebviewSleepLru(
      state,
      [
        candidate("tab_1"),
        candidate("tab_2"),
        candidate("tab_3"),
        candidate("tab_4", { visible: true }),
      ],
      BASE_TIME + 1_000,
    );
    expect(isBrowserWebviewLive(state, "tab_1")).toBe(false);

    state = wakeBrowserWebviewInLru(state, "tab_1", BASE_TIME + 2_000);
    expect(isBrowserWebviewLive(state, "tab_1")).toBe(true);
    expect(isBrowserWebviewLive(state, "tab_2")).toBe(false);
    expect(listLiveBrowserWebviewIds(state).toSorted()).toEqual(["tab_1", "tab_3", "tab_4"]);
  });

  it("projects mounted tabs purely during render without waiting for effects", () => {
    const candidates = [
      candidate("tab_1", { initialPriorityAtMs: 10 }),
      candidate("tab_2", { initialPriorityAtMs: 20 }),
      candidate("tab_3", { initialPriorityAtMs: 30 }),
      candidate("tab_4", { initialPriorityAtMs: 40 }),
    ];
    // On first render before syncCandidates, top 3 by priority mount immediately.
    const initialMounted = resolveMountedBrowserWebviewIds(
      INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
      candidates,
    );
    expect([...initialMounted].toSorted()).toEqual(["tab_2", "tab_3", "tab_4"]);

    // When a sleeping tab becomes visible, it mounts on the exact same render pass.
    const synced = reconcileBrowserWebviewSleepLru(
      INITIAL_BROWSER_WEBVIEW_SLEEP_LRU_STATE,
      candidates,
      BASE_TIME,
    );
    expect(isBrowserWebviewLive(synced, "tab_1")).toBe(false);
    const wakingMounted = resolveMountedBrowserWebviewIds(synced, [
      candidate("tab_1", { visible: true }),
      candidate("tab_2"),
      candidate("tab_3"),
      candidate("tab_4"),
    ]);
    expect(wakingMounted.has("tab_1")).toBe(true);
  });

  it("debounces hover wake for 120ms, cancels on leave, and schedules idle sweeps in the store", () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);

    const woken: string[] = [];
    const hover = createBrowserWebviewHoverWakeController({
      onWake: (tabId) => woken.push(tabId),
    });

    // Pointer leaves before 120ms -> no wake.
    hover.schedule("tab_1");
    vi.advanceTimersByTime(119);
    hover.cancel("tab_1");
    vi.advanceTimersByTime(50);
    expect(woken).toEqual([]);

    // Moving hover from tab_1 to tab_2 cancels tab_1 and wakes only tab_2 at 120ms.
    hover.schedule("tab_1");
    vi.advanceTimersByTime(60);
    hover.schedule("tab_2");
    vi.advanceTimersByTime(60);
    expect(woken).toEqual([]);
    vi.advanceTimersByTime(60);
    expect(woken).toEqual(["tab_2"]);
    hover.dispose();

    // Store automatically sweeps an idle tab after 5 minutes and wakes it on request.
    useBrowserWebviewSleepStore
      .getState()
      .syncCandidates([candidate("tab_active", { visible: true }), candidate("tab_idle")]);
    expect(isBrowserWebviewLive(useBrowserWebviewSleepStore.getState().lruState, "tab_idle")).toBe(
      true,
    );

    vi.advanceTimersByTime(BROWSER_WEBVIEW_IDLE_SLEEP_MS);
    expect(isBrowserWebviewLive(useBrowserWebviewSleepStore.getState().lruState, "tab_idle")).toBe(
      false,
    );

    requestBrowserWebviewWake("tab_idle");
    expect(isBrowserWebviewLive(useBrowserWebviewSleepStore.getState().lruState, "tab_idle")).toBe(
      true,
    );
  });
});
