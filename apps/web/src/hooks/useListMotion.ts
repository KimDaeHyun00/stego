import { useLayoutEffect, useRef } from "react";

import { createSidebarListMotion } from "~/components/Sidebar.motion";

/**
 * Rows glide when a list reorders and fade when they come or go. `layoutKey` names the order and
 * height of the rows, so an update that moves nothing costs no layout read. Give the list a
 * position, and keep every row a keyed direct child.
 */
export function useListMotion(layoutKey: string): (list: HTMLUListElement) => () => void {
  const motionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- animates committed DOM geometry before paint when the rows change places
  useLayoutEffect(() => {
    motionRef.current?.update(true);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The key stands for the DOM order the effect reads.
    layoutKey,
  ]);
  return (list) => {
    const motion = createSidebarListMotion(list);
    motionRef.current = motion;
    motion.update(false);
    return () => {
      motion.dispose();
      if (motionRef.current === motion) motionRef.current = null;
    };
  };
}
