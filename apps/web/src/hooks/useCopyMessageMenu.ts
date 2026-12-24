import { useGT } from "gt-react";

import type { ContextMenuAction } from "../contextMenuActions";
import { writeTextToClipboard } from "./useCopyToClipboard";

/** Copying a message that has no copy button of its own. */
export function useCopyMessageMenu() {
  const gt = useGT();
  return (text: string): ReadonlyArray<ContextMenuAction> =>
    text.trim() === ""
      ? []
      : [
          {
            label: gt`Copy message`,
            run: () => void writeTextToClipboard(text).catch(() => undefined),
          },
        ];
}
