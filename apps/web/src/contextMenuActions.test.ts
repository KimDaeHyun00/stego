import type { ContextMenuItem } from "@stego-dev/contracts";
import type { MouseEvent } from "react";
import { expect, it, vi } from "vite-plus/test";

import { openContextMenu } from "./contextMenuActions";

const show = vi.hoisted(() => vi.fn());
vi.mock("./localApi", () => ({ readLocalApi: () => ({ contextMenu: { show } }) }));

const click = {
  type: "contextmenu",
  button: 2,
  preventDefault: () => undefined,
  stopPropagation: () => undefined,
} as unknown as MouseEvent;

it("runs what is picked, also from a menu inside the menu", async () => {
  const ran: string[] = [];
  const item = (label: string) => ({ label, run: () => void ran.push(label) });
  const flat = (items: ReadonlyArray<ContextMenuItem>): ReadonlyArray<ContextMenuItem> =>
    items.flatMap((one) => (one.children ? flat(one.children) : [one]));
  const labels = ["first", "inner one", "inner two", "last"];
  for (const label of labels) {
    show.mockImplementationOnce(
      async (items: ReadonlyArray<ContextMenuItem>) =>
        flat(items).find((one) => one.label === label)!.id,
    );
    openContextMenu(click, [
      item("first"),
      { label: "more", children: [item("inner one"), item("inner two")] },
      item("last"),
    ]);
    await vi.waitFor(() => expect(ran.at(-1)).toBe(label));
  }
  expect(ran).toEqual(labels);
});
