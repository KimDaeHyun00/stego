import { type MouseEvent, type ReactNode, useState } from "react";

import { hasOwnContextMenu } from "../contextMenuActions";

/**
 * A row's "⋯" menu, which a right click on the row opens too, at the pointer: `menu` goes on the
 * `Menu`, `popup` on its `MenuPopup` and `onContextMenu` on the row.
 */
export function useRowMenu() {
  const [open, setOpen] = useState(false);
  const [pointer, setPointer] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const openAt = (event: Pick<MouseEvent, "clientX" | "clientY">) => {
    setPointer({ x: event.clientX, y: event.clientY });
    setOpen(true);
  };
  return {
    menu: {
      open,
      onOpenChange: (next: boolean) => {
        setOpen(next);
        // One that closes fades where it stands, so only the button's own click moves it back.
        if (next) setPointer(null);
      },
    },
    popup:
      pointer === null
        ? ({ align: "end" } as const)
        : ({
            align: "start",
            sideOffset: 0,
            anchor: { getBoundingClientRect: () => new DOMRect(pointer.x, pointer.y, 0, 0) },
          } as const),
    openAt,
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if (hasOwnContextMenu(event)) return;
      event.preventDefault();
      event.stopPropagation();
      openAt(event);
    },
  };
}

export type RowMenuProps = ReturnType<typeof useRowMenu>;

/** For rows drawn in a loop, which cannot call the hook themselves. */
export function RowMenu(props: { readonly children: (rowMenu: RowMenuProps) => ReactNode }) {
  return props.children(useRowMenu());
}
