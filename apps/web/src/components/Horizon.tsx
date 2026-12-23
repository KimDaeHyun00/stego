import type { CSSProperties, ReactNode } from "react";

import { observeVisibleAnimation } from "~/lib/visibleAnimation";

import "./Horizon.css";

/** When the light last came up, and when the last horizon left. */
const morning = { brokeAt: 0, leftAt: 0 };

/**
 * A horizon that follows another one at once carries on where that one was, so the light comes up when
 * somebody arrives and not again with every page. The first one carries on from the loading screen.
 */
function attach(horizon: HTMLDivElement | null) {
  if (horizon === null) return;
  const now = performance.now();
  const loading = document.getElementById("boot-shell")?.checkVisibility() ?? false;
  if (!loading && now - morning.leftAt > 500) morning.brokeAt = now;
  for (const animation of horizon.getAnimations({ subtree: true })) {
    animation.currentTime = now - morning.brokeAt;
  }
  const stopObserving = observeVisibleAnimation(horizon);
  return () => {
    morning.leftAt = performance.now();
    stopObserving?.();
  };
}

/**
 * Stego's picture: a light behind the edge of a planet. It fills the nearest positioned parent with
 * the edge peaking at `y`, or lies `underfoot` of that parent. It says nothing to assistive technology.
 */
export function Horizon({
  y,
  underfoot,
  className,
  children,
}: {
  readonly y?: string;
  /** Where in its parent the feet are that stand on it, from the top. */
  readonly underfoot?: string;
  readonly className?: string;
  /** Whoever stands on its highest point. */
  readonly children?: ReactNode;
}) {
  return (
    <div
      ref={attach}
      aria-hidden
      data-slot="horizon"
      data-underfoot={underfoot === undefined ? undefined : ""}
      data-stage={underfoot === undefined ? undefined : ""}
      className={className}
      style={{ "--horizon-y": y, "--horizon-foot": underfoot } as CSSProperties}
    >
      <div data-horizon="sky">
        <div data-horizon="sun" />
        <div data-horizon="grain" />
      </div>
      <div data-horizon="edge" />
      <div data-horizon="flare" />
      {children === undefined ? null : <div data-horizon="top">{children}</div>}
    </div>
  );
}
