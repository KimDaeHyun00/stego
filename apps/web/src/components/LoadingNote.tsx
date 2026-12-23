import { T } from "gt-react";

import { DotMatrix } from "./DotMatrix";

/** What a page says while it waits for what belongs on it, once that takes a moment. */
export function LoadingNote() {
  return (
    <p role="status" className="flex animate-late-in items-center gap-2.5 text-sm text-foreground">
      <DotMatrix mark="connecting" className="text-foreground" />
      <T>Loading…</T>
    </p>
  );
}
