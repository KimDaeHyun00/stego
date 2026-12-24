import type { ScopedThreadRef } from "@stego-dev/contracts";
import { useEffect, type PointerEvent as ReactPointerEvent } from "react";

import {
  cancelThreadIntentPrefetch,
  scheduleThreadIntentPrefetch,
  triggerThreadIntentPrefetch,
} from "~/state/threadIntentPrefetch";

/**
 * Prefetches a thread's read-only HTTP snapshot after an 80ms hover/focus intent
 * delay without opening a WebSocket subscription.
 */
export function useThreadIntentPrefetch(threadRef: ScopedThreadRef) {
  const { environmentId, threadId } = threadRef;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- cancels a pending intent timer when the row unmounts or changes target
  useEffect(
    () => () => {
      cancelThreadIntentPrefetch({ environmentId, threadId });
    },
    [environmentId, threadId],
  );
  return {
    onPointerEnter: (event: ReactPointerEvent) => {
      if (event.pointerType !== "mouse") return;
      scheduleThreadIntentPrefetch({ environmentId, threadId });
    },
    onPointerLeave: () => {
      cancelThreadIntentPrefetch({ environmentId, threadId });
    },
    onFocus: () => {
      scheduleThreadIntentPrefetch({ environmentId, threadId });
    },
    onBlur: () => {
      cancelThreadIntentPrefetch({ environmentId, threadId });
    },
    onPointerDown: () => {
      triggerThreadIntentPrefetch({ environmentId, threadId });
    },
  };
}
