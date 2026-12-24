import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ThreadId,
  type ClientSettings,
  type DesktopPreviewBridge,
  type PreviewSessionSnapshot,
} from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";

const mocks = vi.hoisted(() => ({
  getClientSettings: vi.fn<() => Promise<ClientSettings | null>>(),
  setClientSettings: vi.fn<(settings: ClientSettings) => Promise<void>>(),
  createTab: vi.fn<DesktopPreviewBridge["createTab"]>(),
  closeTab: vi.fn<DesktopPreviewBridge["closeTab"]>(),
  registerWebview: vi.fn<DesktopPreviewBridge["registerWebview"]>(),
  getPreviewConfig: vi.fn<DesktopPreviewBridge["getPreviewConfig"]>(),
}));

vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

vi.mock(import("~/localApi"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ensureLocalApi: () => ({ ...actual.ensureLocalApi(), persistence: mocks as never }),
  };
});

// The Electron desktop bridge; a browser has none.
vi.mock(import("~/components/preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: {
    createTab: mocks.createTab,
    closeTab: mocks.closeTab,
    registerWebview: mocks.registerWebview,
    getPreviewConfig: mocks.getPreviewConfig,
    onStateChange: () => () => {},
  } as never,
}));

vi.mock(import("~/components/preview/usePreviewBridge"), async (original) => ({
  ...(await original()),
  usePreviewBridge: () => undefined,
}));

import {
  __resetClientSettingsPersistenceForTests,
  ensureClientSettingsHydrated,
} from "~/hooks/useSettings";
import {
  applyPreviewDesktopState,
  type DesktopPreviewOverlay,
  reconcilePreviewServerSessions,
  resetPreviewStateForTests,
} from "~/previewStateStore";
import { AppAtomRegistryProvider } from "~/rpc/atomRegistry";
import { acquireBrowserSurface } from "./browserSurfaceStore";
import {
  BROWSER_WEBVIEW_IDLE_SLEEP_MS,
  requestBrowserWebviewWake,
  resetBrowserWebviewSleepLruForTests,
} from "./browserWebviewSleepLru";
import { ElectronBrowserHost } from "./ElectronBrowserHost";
import { previewRuntimeTabId } from "./previewRuntimeTabId";

const threadRef = scopeThreadRef(
  EnvironmentId.make("host-webview-order"),
  ThreadId.make("thread-webview-order"),
);

const snapshot = (tabId: string, updatedAt: string): PreviewSessionSnapshot => ({
  threadId: threadRef.threadId,
  tabId,
  navStatus: { _tag: "Success", url: `https://example.com/${tabId}`, title: tabId },
  canGoBack: false,
  canGoForward: false,
  updatedAt,
});

function setup(): Disposable {
  __resetClientSettingsPersistenceForTests();
  mocks.getClientSettings.mockReset().mockResolvedValue(DEFAULT_CLIENT_SETTINGS);
  mocks.setClientSettings.mockReset().mockResolvedValue(undefined);
  mocks.createTab.mockReset().mockResolvedValue(undefined);
  mocks.closeTab.mockReset().mockResolvedValue(undefined);
  mocks.registerWebview.mockReset().mockResolvedValue(undefined);
  mocks.getPreviewConfig.mockReset().mockResolvedValue({
    partition: "persist:t3-preview-default",
    webPreferences: "contextIsolation=yes",
    preloadUrl: null,
  });
  return {
    [Symbol.dispose]() {
      resetBrowserWebviewSleepLruForTests();
      resetPreviewStateForTests();
      __resetClientSettingsPersistenceForTests();
    },
  };
}

async function renderHost() {
  await using stack = new AsyncDisposableStack();
  const screen = stack.use(
    await render(
      <AppAtomRegistryProvider>
        <ElectronBrowserHost />
      </AppAtomRegistryProvider>,
    ),
  );
  // Unmounting releases each tab on a close timer; run it now so it never fires in a later test.
  stack.defer(async () => {
    using _timers = fakeTimers();
    await screen.unmount();
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(() => ensureClientSettingsHydrated());
  const environment = stack.move();
  return { container: screen.container, [Symbol.asyncDispose]: () => environment.disposeAsync() };
}

describe("ElectronBrowserHost", () => {
  it("never moves a tab's webview when the server reorders tabs by last update", async () => {
    using _state = setup();
    reconcilePreviewServerSessions(threadRef, {
      sessions: [
        snapshot("tab_7", "2026-01-01T00:00:01.000Z"),
        snapshot("tab_8", "2026-01-01T00:00:02.000Z"),
      ],
      serverEpoch: "server-a",
      revision: 1,
    });
    await using screen = await renderHost();

    const host = screen.container.querySelector("[data-electron-browser-host]")!;
    const webviews = () => [...host.querySelectorAll("webview")];
    const before = webviews();
    expect(before.map((node) => node.getAttribute("data-preview-server-tab")).toSorted()).toEqual([
      "tab_7",
      "tab_8",
    ]);

    // Electron destroys a webview's guest when its element leaves the DOM, so a reorder that
    // detaches and re-inserts the element blanks the tab.
    const detached: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) detached.push(...record.removedNodes);
    });
    observer.observe(host, { childList: true, subtree: true });

    await act(async () => {
      reconcilePreviewServerSessions(threadRef, {
        sessions: [
          snapshot("tab_8", "2026-01-01T00:00:02.000Z"),
          snapshot("tab_7", "2026-01-01T00:00:03.000Z"),
        ],
        serverEpoch: "server-a",
        revision: 2,
      });
    });
    observer.takeRecords().forEach((record) => detached.push(...record.removedNodes));
    observer.disconnect();

    expect(detached).toEqual([]);
    const after = webviews();
    expect(after).toHaveLength(2);
    expect(after.every((node, index) => node.isSameNode(before[index]!))).toBe(true);
  });

  it("sleeps tabs past the 3-live LRU without detaching surviving webviews and supports wake", async () => {
    using _state = setup();
    reconcilePreviewServerSessions(threadRef, {
      sessions: [
        snapshot("tab_1", "2026-01-01T00:00:01.000Z"),
        snapshot("tab_2", "2026-01-01T00:00:02.000Z"),
        snapshot("tab_3", "2026-01-01T00:00:03.000Z"),
      ],
      serverEpoch: "server-a",
      revision: 1,
    });
    await using screen = await renderHost();

    const host = screen.container.querySelector("[data-electron-browser-host]")!;
    const webviews = () => [...host.querySelectorAll("webview")];
    const beforeByTab = new Map(
      webviews().map((node) => [node.getAttribute("data-preview-server-tab")!, node]),
    );
    expect([...beforeByTab.keys()]).toEqual(["tab_1", "tab_2", "tab_3"]);

    // Adding a 4th session sleeps tab_1 while tab_2 and tab_3 keep their exact DOM nodes in order.
    await act(async () => {
      reconcilePreviewServerSessions(threadRef, {
        sessions: [
          snapshot("tab_1", "2026-01-01T00:00:01.000Z"),
          snapshot("tab_2", "2026-01-01T00:00:02.000Z"),
          snapshot("tab_3", "2026-01-01T00:00:03.000Z"),
          snapshot("tab_4", "2026-01-01T00:00:04.000Z"),
        ],
        serverEpoch: "server-a",
        revision: 2,
      });
    });

    const afterEvict = webviews();
    expect(afterEvict.map((node) => node.getAttribute("data-preview-server-tab"))).toEqual([
      "tab_2",
      "tab_3",
      "tab_4",
    ]);
    expect(afterEvict[0]!.isSameNode(beforeByTab.get("tab_2")!)).toBe(true);
    expect(afterEvict[1]!.isSameNode(beforeByTab.get("tab_3")!)).toBe(true);

    // Waking tab_1 inserts it ahead of tab_3/tab_4 in runtimeTabId order without detaching them.
    const tab3BeforeWake = afterEvict[1]!;
    const tab4BeforeWake = afterEvict[2]!;
    const detached: Node[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) detached.push(...record.removedNodes);
    });
    observer.observe(host, { childList: true, subtree: true });

    await act(async () => {
      requestBrowserWebviewWake(previewRuntimeTabId(threadRef, "server-a", "tab_1"));
    });
    observer.takeRecords().forEach((record) => detached.push(...record.removedNodes));
    observer.disconnect();

    const afterWake = webviews();
    expect(afterWake.map((node) => node.getAttribute("data-preview-server-tab"))).toEqual([
      "tab_1",
      "tab_3",
      "tab_4",
    ]);
    expect(afterWake[1]!.isSameNode(tab3BeforeWake)).toBe(true);
    expect(afterWake[2]!.isSameNode(tab4BeforeWake)).toBe(true);
    expect(
      detached.some((node) => node.contains(tab3BeforeWake) || node.contains(tab4BeforeWake)),
    ).toBe(false);
  });

  it("never sleeps visible, PiP, audible, or agent-controlled tabs after idle TTL", async () => {
    using _state = setup();
    using _timers = fakeTimers();

    const overlay = (overrides: Partial<DesktopPreviewOverlay>): DesktopPreviewOverlay => ({
      hasWebContents: true,
      navStatus: { _tag: "Success", url: "https://example.com", title: "Example" },
      canGoBack: false,
      canGoForward: false,
      loading: false,
      zoomFactor: 1,
      pictureInPicture: false,
      colorScheme: "system",
      audioMuted: false,
      audible: false,
      controller: "none",
      viewerSize: null,
      favicon: null,
      ...overrides,
    });

    reconcilePreviewServerSessions(threadRef, {
      sessions: [
        snapshot("tab_visible", "2026-01-01T00:00:01.000Z"),
        snapshot("tab_pip", "2026-01-01T00:00:02.000Z"),
        snapshot("tab_audio", "2026-01-01T00:00:03.000Z"),
        snapshot("tab_agent", "2026-01-01T00:00:04.000Z"),
        snapshot("tab_idle", "2026-01-01T00:00:05.000Z"),
      ],
      serverEpoch: "server-a",
      revision: 1,
    });
    applyPreviewDesktopState(threadRef, "tab_pip", overlay({ pictureInPicture: true }));
    applyPreviewDesktopState(threadRef, "tab_audio", overlay({ audible: true }));
    applyPreviewDesktopState(threadRef, "tab_agent", overlay({ controller: "agent" }));

    const visibleRuntimeTabId = previewRuntimeTabId(threadRef, "server-a", "tab_visible");
    const lease = acquireBrowserSurface(visibleRuntimeTabId);
    lease.present({ x: 0, y: 0, width: 800, height: 600 }, true);
    try {
      await using screen = await renderHost();
      const host = screen.container.querySelector("[data-electron-browser-host]")!;
      const mountedTabs = () =>
        [...host.querySelectorAll("webview")].map((node) =>
          node.getAttribute("data-preview-server-tab"),
        );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(BROWSER_WEBVIEW_IDLE_SLEEP_MS + 1_000);
      });

      expect(mountedTabs()).toEqual(["tab_agent", "tab_audio", "tab_pip", "tab_visible"]);
    } finally {
      lease.release();
    }
  });
});
