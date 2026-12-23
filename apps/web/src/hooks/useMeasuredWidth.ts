import { useState } from "react";

import { observeResize } from "~/lib/observeResize";

/** For pictures drawn in pixels: how wide their frame is, or null before the first layout. */
export function useMeasuredWidth(): readonly [
  attach: (frame: HTMLDivElement) => () => void,
  width: number | null,
] {
  const [width, setWidth] = useState<number | null>(null);
  const attach = (frame: HTMLDivElement) => {
    const measure = () => setWidth(frame.clientWidth);
    measure();
    return observeResize(frame, measure);
  };
  return [attach, width];
}
