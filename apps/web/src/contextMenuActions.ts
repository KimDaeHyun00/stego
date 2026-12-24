import type { ContextMenuItem } from "@stego-dev/contracts";
import type { MouseEvent } from "react";

import { contextMenuSourceOf } from "./contextMenuSource";
import { readLocalApi } from "./localApi";

/**
 * Whether what was clicked has a menu of its own: a field, a link, selected text, or a popup the
 * element opened, whose events bubble here through React.
 */
export function hasOwnContextMenu(event: MouseEvent<HTMLElement>): boolean {
  const { currentTarget, target } = event;
  const selection = window.getSelection();
  return (
    event.defaultPrevented ||
    !(target instanceof Element) ||
    !currentTarget.contains(target) ||
    target.closest("input, textarea, [contenteditable], a[href]") !== null ||
    (selection !== null && !selection.isCollapsed && selection.containsNode(currentTarget, true))
  );
}

export type ContextMenuAction = Omit<ContextMenuItem, "id" | "header" | "children"> &
  (
    | { readonly run: () => void }
    /** Opens a menu of its own. */
    | { readonly children: ReadonlyArray<ContextMenuAction> }
  );

/** Shows `actions` at the pointer and runs the one that is picked. */
export function openContextMenu(event: MouseEvent, actions: ReadonlyArray<ContextMenuAction>) {
  const api = readLocalApi();
  if (!api || actions.length === 0) return;
  event.preventDefault();
  event.stopPropagation();
  const runs: Array<() => void> = [];
  const itemsOf = (list: ReadonlyArray<ContextMenuAction>): ReadonlyArray<ContextMenuItem> =>
    list.map((action) => {
      if ("children" in action) return { ...action, id: "", children: itemsOf(action.children) };
      const { run, ...item } = action;
      return { ...item, id: String(runs.push(run) - 1) };
    });
  void api.contextMenu
    .show(itemsOf(actions), { x: event.clientX, y: event.clientY }, contextMenuSourceOf(event))
    .then(
      (picked) => {
        if (picked !== null) runs[Number(picked)]?.();
      },
      () => undefined,
    );
}

/** What `buttons` do, as items that press them. */
const buttonActions = (
  buttons: Iterable<HTMLButtonElement> = [],
): ReadonlyArray<ContextMenuAction> =>
  [...buttons].flatMap((button) => {
    const words = [...button.childNodes].filter(
      (node) => !(node instanceof Element && node.ariaHidden === "true"),
    );
    const label = (button.ariaLabel ?? words.map((node) => node.textContent).join("")).trim();
    // One that opens a popup of its own would open it where nobody clicked.
    return label === "" || button.ariaHasPopup !== null
      ? []
      : [{ label, disabled: button.disabled, run: () => button.click() }];
  });

/**
 * A message's menu: what its own buttons do, marked by `data-message-actions`, after those of the
 * code block that was clicked. The order is that of Orca's chat menu (MIT). `more` is what the
 * message has no button for.
 */
export function openMessageMenu(
  event: MouseEvent<HTMLElement>,
  more: ReadonlyArray<ContextMenuAction> = [],
) {
  const { currentTarget, target } = event;
  if (hasOwnContextMenu(event) || !(target instanceof Element) || target.closest("img, video")) {
    return;
  }
  const ofCode = buttonActions(
    target
      .closest(".chat-markdown-codeblock")
      ?.querySelectorAll<HTMLButtonElement>("[role=toolbar] button"),
  );
  const ofMessage = [
    ...buttonActions(
      currentTarget.querySelectorAll("[data-message-actions] button, button[data-message-actions]"),
    ),
    ...more,
  ];
  openContextMenu(event, [
    ...ofCode,
    ...ofMessage.map((action, index) =>
      index === 0 && ofCode.length > 0 ? { ...action, separatorBefore: true } : action,
    ),
  ]);
}
