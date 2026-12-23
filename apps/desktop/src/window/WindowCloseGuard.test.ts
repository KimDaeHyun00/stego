import type * as Electron from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { WINDOW_CLOSE_REQUEST_CHANNEL } from "../ipc/channels.ts";
import { guardWindowClose, WINDOW_CLOSE_QUESTION_TIMEOUT_MS } from "./WindowCloseGuard.ts";

describe("guardWindowClose", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("holds a close that would stop work, but never for a page that does not answer", () => {
    const send = vi.fn();
    const quit = vi.fn();
    const window = { isDestroyed: () => false, webContents: { send } };
    const guard = guardWindowClose(window as unknown as Electron.BrowserWindow, quit);

    expect(guard.hold()).toBe(false);
    expect(send).not.toHaveBeenCalled();

    guard.setGuarded(true);
    expect(guard.hold()).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith(WINDOW_CLOSE_REQUEST_CHANNEL);
    guard.acknowledge();
    vi.advanceTimersByTime(WINDOW_CLOSE_QUESTION_TIMEOUT_MS);
    expect(quit).not.toHaveBeenCalled();

    // The page hangs with its question up, and the X is pressed again.
    expect(guard.hold()).toBe(true);
    vi.advanceTimersByTime(WINDOW_CLOSE_QUESTION_TIMEOUT_MS);
    expect(quit).toHaveBeenCalledOnce();

    guard.setGuarded(false);
    expect(guard.hold()).toBe(false);
  });
});
