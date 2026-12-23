import { useAtomValue } from "@effect/atom-react";
import { part, plural, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef } from "react";

import { APP_BASE_NAME } from "../../branding";
import { requestConfirmDialog } from "../../confirmDialog";
import { localRunningThreadCountAtom } from "../../state/threads";

/**
 * The window's own X quits the app, and with it the servers it runs. While they have work, a press
 * on it asks first.
 */
export function WindowCloseQuestion() {
  const gt = useGT();
  const running = useAtomValue(localRunningThreadCountAtom);
  const guarded = running > 0;
  const asking = useRef(false);

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- tells the desktop shell whether a close would stop something
  useEffect(() => {
    void window.desktopBridge?.windowClose?.setGuarded(guarded).catch(() => undefined);
  }, [guarded]);

  const ask = useEffectEvent(async () => {
    const shell = window.desktopBridge?.windowClose;
    if (shell === undefined) return;
    void shell.acknowledge().catch(() => undefined);
    if (asking.current) return;
    asking.current = true;
    const confirmed = await requestConfirmDialog(
      `${gt`Quit ${{ app: APP_BASE_NAME }}?`}\n\n${gt`${plural(
        { count: running },
        {
          one: part`${{ count: running }} task is still running on this computer and stops with the app. Its conversation is kept.`,
          other: part`${{ count: running }} tasks are still running on this computer and stop with the app. Their conversations are kept.`,
        },
      )}`}`,
      { variant: "destructive", confirmLabel: gt({ context: "verb, closes the app" })`Quit` },
    );
    asking.current = false;
    // Without a host to ask with, the press on the X stands.
    if (confirmed !== false) await shell.confirm();
  });

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- the desktop shell passes on a press on the window's own X
  useEffect(() => window.desktopBridge?.windowClose?.onRequest(() => void ask()), []);

  return null;
}
