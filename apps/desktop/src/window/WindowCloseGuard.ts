// @effect-diagnostics globalTimers:off -- A close event is answered synchronously, outside any Effect runtime.

import type * as Electron from "electron";

import { WINDOW_CLOSE_REQUEST_CHANNEL } from "../ipc/channels.ts";

/** How long the page may take to put its question up before the window closes without it. */
export const WINDOW_CLOSE_QUESTION_TIMEOUT_MS = 2_000;

export interface WindowCloseGuard {
  /** The page has something running that would stop with the app. */
  readonly setGuarded: (guarded: boolean) => void;
  /** Whether this close waits for the page, which is asked. */
  readonly hold: () => boolean;
  /** The question is up, so the page decides from here. */
  readonly acknowledge: () => void;
}

const guards = new WeakMap<Electron.BrowserWindow, WindowCloseGuard>();

export const windowCloseGuardOf = (window: Electron.BrowserWindow): WindowCloseGuard | undefined =>
  guards.get(window);

/**
 * Closing the main window quits the app on Windows and Linux, and with it the servers it runs, so a
 * press on the window's own X that would stop something asks first. A page that hangs, crashed or
 * is still loading says nothing, and never keeps the window open.
 */
export function guardWindowClose(
  window: Electron.BrowserWindow,
  quit: () => void,
): WindowCloseGuard {
  let guarded = false;
  let unanswered: NodeJS.Timeout | undefined;
  const guard: WindowCloseGuard = {
    setGuarded: (next) => {
      guarded = next;
    },
    hold: () => {
      if (!guarded || window.isDestroyed()) return false;
      clearTimeout(unanswered);
      unanswered = setTimeout(quit, WINDOW_CLOSE_QUESTION_TIMEOUT_MS);
      window.webContents.send(WINDOW_CLOSE_REQUEST_CHANNEL);
      return true;
    },
    acknowledge: () => clearTimeout(unanswered),
  };
  guards.set(window, guard);
  return guard;
}
