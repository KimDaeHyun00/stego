import {
  type SideThreadOpenIntent,
  sideThreadOpenIntentOf,
} from "@stego-dev/client-runtime/side-thread";
import { useGT } from "gt-react";
import { createContext, use, type KeyboardEvent, type MouseEvent } from "react";

import { type ContextMenuAction, openContextMenu } from "../contextMenuActions";
import { isMacPlatform } from "../lib/utils";

/**
 * False where the threads a view names cannot be opened from it, such as a read-only timeline
 * with no environment behind it. Nothing that would open one is offered there.
 */
export const SideThreadsOpenContext = createContext(true);

/**
 * What every row, card and chip that opens a subagent, a side chat or a linked thread shares:
 * click and Enter open it where the setting says, the modifier or a middle click in the other
 * place, and the context menu names both, then `menu`. `panel: false`: no panel can show it.
 * Where threads cannot be opened (`SideThreadsOpenContext`) it gives no handlers at all.
 */
export function useSideThreadTrigger() {
  const gt = useGT();
  const canOpen = use(SideThreadsOpenContext);
  return (
    open: (intent: SideThreadOpenIntent) => void,
    options?: { readonly panel?: boolean; readonly menu?: ReadonlyArray<ContextMenuAction> },
  ) => {
    if (!canOpen) return {};
    const mac = isMacPlatform(navigator.platform);
    return {
      onClick: (event: MouseEvent) => open(sideThreadOpenIntentOf(event, mac)),
      // Middle button: keeps the browser's autoscroll from starting under the click.
      onMouseDown: (event: MouseEvent) => {
        if (event.button === 1) event.preventDefault();
      },
      onAuxClick: (event: MouseEvent) => {
        if (event.button !== 1) return;
        event.preventDefault();
        open("alternate");
      },
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key !== "Enter" || sideThreadOpenIntentOf(event, mac) !== "alternate") return;
        event.preventDefault();
        open("alternate");
      },
      onContextMenu: (event: MouseEvent) =>
        openContextMenu(event, [
          ...(options?.panel === false
            ? []
            : [{ label: gt`Open in side panel`, run: () => open("panel") }]),
          { label: gt`Open in main view`, run: () => open("main") },
          ...(options?.menu ?? []),
        ]),
    };
  };
}
