interface ObservedAnimation {
  element: HTMLElement | SVGElement;
  intersecting: boolean;
}

/**
 * Loops that move in steps take each step on this beat, so all that are on screen move in the same
 * frame. On times of their own, every one of them would have the screen drawn again for itself.
 */
const BEAT_MS = 50;

const animations = new Map<Element, ObservedAnimation>();
const offBeat = new Set<Element>();
let observer: IntersectionObserver | null = null;
let reducedMotion: MediaQueryList | null = null;

/** Moves the loops in an element that just began to play onto the beat, by 25ms at most. */
export function joinBeat(element: Element | null) {
  if (element === null) return;
  if (offBeat.size === 0) requestAnimationFrame(alignLoops);
  offBeat.add(element);
}

function alignLoops() {
  const now = Number(document.timeline.currentTime);
  for (const element of offBeat) {
    for (const loop of element.getAnimations({ subtree: true })) {
      if (loop.playState !== "running" || loop.effect?.getTiming().iterations !== Infinity)
        continue;
      const began = now - Number(loop.currentTime);
      loop.startTime = Math.round(began / BEAT_MS) * BEAT_MS;
    }
  }
  offBeat.clear();
}

function updateAnimation(animation: ObservedAnimation) {
  const running =
    animation.intersecting && document.visibilityState === "visible" && !reducedMotion?.matches;
  animation.element.style.setProperty("--visible-animation-state", running ? "running" : "paused");
  animation.element.style.setProperty(
    "--visible-animation-will-change",
    running ? "transform" : "auto",
  );
  if (running) joinBeat(animation.element);
}

function updateAnimations() {
  for (const animation of animations.values()) updateAnimation(animation);
}

export function observeVisibleAnimation(element: HTMLElement | SVGElement | null) {
  if (element === null) return;
  element.style.setProperty("--visible-animation-state", "paused");
  element.style.setProperty("--visible-animation-will-change", "auto");
  if (typeof IntersectionObserver === "undefined") return;

  if (observer === null) {
    reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion.addEventListener("change", updateAnimations);
    document.addEventListener("visibilitychange", updateAnimations);
    observer = new IntersectionObserver((entries, source) => {
      if (source !== observer) return;
      for (const entry of entries) {
        const animation = animations.get(entry.target);
        if (!animation) continue;
        animation.intersecting = entry.isIntersecting;
        updateAnimation(animation);
      }
    });
  }

  const animation = { element, intersecting: false };
  animations.set(element, animation);
  observer.observe(element);

  return () => {
    if (animations.get(element) !== animation) return;
    animations.delete(element);
    observer?.unobserve(element);
    element.style.setProperty("--visible-animation-state", "paused");
    element.style.setProperty("--visible-animation-will-change", "auto");
    if (animations.size === 0) {
      observer?.disconnect();
      observer = null;
      reducedMotion?.removeEventListener("change", updateAnimations);
      reducedMotion = null;
      document.removeEventListener("visibilitychange", updateAnimations);
    }
  };
}
