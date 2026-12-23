import { useLayoutEffect, useRef } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

/**
 * One marker for the selected row of a list. It travels to the next row instead of blinking from
 * one to the other. Place it inside the positioned parent of the rows, and give each row
 * `data-highlight-key`. `card` is a frame for a grid: it follows sideways too.
 */
export function SlidingHighlight({
  activeKey,
  layoutKey,
  fit = "row",
  className,
}: {
  readonly activeKey: string | null;
  /** Changes whenever rows move, so the marker follows its row. */
  readonly layoutKey: string;
  readonly fit?: "row" | "card";
  readonly className?: string;
}) {
  const markerRef = useRef<HTMLSpanElement | null>(null);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- places the marker from the row's measured geometry, which only the DOM knows
  useLayoutEffect(() => {
    const marker = markerRef.current;
    const scope = marker?.parentElement;
    if (marker === null || scope == null) return;
    const place = () => {
      const row =
        activeKey === null
          ? null
          : scope.querySelector<HTMLElement>(`[data-highlight-key="${CSS.escape(activeKey)}"]`);
      if (row === null || row.offsetHeight === 0) {
        delete marker.dataset.shown;
        return;
      }
      let top = 0;
      let left = 0;
      for (
        let node: HTMLElement | null = row;
        node !== null && node !== scope;
        node = node.offsetParent as HTMLElement | null
      ) {
        top += node.offsetTop;
        left += node.offsetLeft;
      }
      const arriving = marker.dataset.shown === undefined;
      // It fades in where it belongs; only a marker already on screen has somewhere to travel from.
      if (arriving) marker.style.transitionProperty = "opacity";
      marker.style.translate = fit === "card" ? `${left}px ${top}px` : `0 ${top}px`;
      if (fit === "card") marker.style.width = `${row.offsetWidth}px`;
      marker.style.height = `${row.offsetHeight}px`;
      marker.dataset.shown = "";
      if (arriving) requestAnimationFrame(() => marker.style.removeProperty("transition-property"));
    };
    place();
    return observeResize(scope, place);
  }, [
    activeKey,
    fit,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Rows moving is what puts the marker out of place.
    layoutKey,
  ]);
  return (
    <span
      ref={markerRef}
      aria-hidden
      className={cn(
        "pointer-events-none absolute top-0 opacity-0 transition-[translate,width,height,opacity] duration-350 ease-spring data-shown:opacity-100 motion-reduce:transition-none",
        fit === "card"
          ? "left-0 rounded-2xl border-2 border-primary"
          : "inset-x-(--sidebar-content-inset) rounded-lg bg-sidebar-row-active dark:bg-sidebar-foreground/10",
        className,
      )}
    />
  );
}
