import { useGT } from "gt-react";
import { ArrowRightIcon } from "lucide-react";

import { Kbd } from "../ui/kbd";

/** Follows the ghost text of a suggested reply: the key that fills it in, or a button to tap. */
export function SuggestedReplyHint({
  onAccept,
  focusEditor,
}: {
  readonly onAccept: () => void;
  readonly focusEditor: () => void;
}) {
  const gt = useGT();
  return (
    // The ghost text ignores pointer events so clicks reach the editor; only this hint opts back in.
    // `top` lifts it without moving the line, so the text stays put when it is accepted.
    <button
      type="button"
      tabIndex={-1}
      aria-label={gt`Use suggested reply`}
      className="pointer-events-auto relative -top-px ms-2 inline-flex cursor-pointer rounded pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2 [&:hover_kbd]:text-foreground"
      onPointerDown={(event) => event.preventDefault()}
      // Screen readers can focus it from browse mode. Focus moves before the browser inserts the
      // key, so the letter starts the draft; Space still presses the button.
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (event.key !== " " && /^.$/u.test(event.key)) focusEditor();
      }}
      onClick={onAccept}
    >
      <span dir="ltr" className="pointer-coarse:hidden">
        <Kbd variant="outline">⇥ Tab</Kbd>
      </span>
      <span
        aria-hidden="true"
        className="hidden h-5 items-center justify-center rounded-full border border-foreground/15 px-1.5 text-muted-foreground pointer-coarse:inline-flex"
      >
        <ArrowRightIcon className="size-3.5 rtl:rotate-180" />
      </span>
    </button>
  );
}
