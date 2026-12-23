import { useLayoutEffect, useRef } from "react";

import { observeResize } from "~/lib/observeResize";

type Place = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};

// Clones and layout reads add up, so a grid that empties at once just empties.
const MAX_LEAVING = 24;

const placesOf = (list: HTMLElement) =>
  new Map(
    [...list.children].flatMap((node): Array<[HTMLElement, Place]> =>
      node instanceof HTMLElement && node.dataset.leaving === undefined
        ? [
            [
              node,
              {
                left: node.offsetLeft,
                top: node.offsetTop,
                width: node.offsetWidth,
                height: node.offsetHeight,
              },
            ],
          ]
        : [],
    ),
  );

function fadeAway(grid: HTMLElement, card: HTMLElement, from: Place) {
  const ghost = card.cloneNode(true) as HTMLElement;
  // Nothing may take the copy for the card: neither a label nor the marker of the selected one.
  for (const element of [ghost, ...ghost.querySelectorAll("[id], [data-highlight-key]")]) {
    element.removeAttribute("id");
    element.removeAttribute("data-highlight-key");
  }
  ghost.dataset.leaving = "";
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  // A copy is new to the page, so whatever its parts do when they arrive has to stay off.
  ghost.classList.add("transition-none!", "**:transition-none!", "**:animate-none!");
  Object.assign(ghost.style, {
    position: "absolute",
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    margin: "0",
    pointerEvents: "none",
  });
  grid.append(ghost);
  const leave = ghost.animate(
    [
      { opacity: 1, scale: 1 },
      { opacity: 0, scale: 0.95 },
    ],
    { duration: 180, easing: "ease-out", fill: "forwards" },
  );
  leave.addEventListener("finish", () => ghost.remove(), { once: true });
}

/**
 * Cards of a grid glide to their new place when others come, go or change order, and a card that
 * goes fades where it was. `layoutKey` names the cards and their order. Give the grid a position,
 * and keep every card a keyed direct child.
 */
export function useGridMotion(layoutKey: string): (grid: HTMLUListElement) => () => void {
  const gridRef = useRef<HTMLUListElement | null>(null);
  const placesRef = useRef<ReadonlyMap<HTMLElement, Place>>(new Map());
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- animates committed DOM geometry before paint when the cards change places
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (grid === null) return;
    const before = placesRef.current;
    const after = placesOf(grid);
    placesRef.current = after;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const [card, to] of after) {
      const from = before.get(card);
      if (from === undefined || (from.left === to.left && from.top === to.top)) continue;
      card.animate(
        [
          { translate: `${from.left - to.left}px ${from.top - to.top}px` },
          { translate: "0px 0px" },
        ],
        { duration: 380, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
      );
    }
    const gone = [...before].filter(([card]) => !after.has(card));
    if (gone.length > MAX_LEAVING) return;
    for (const [card, from] of gone) fadeAway(grid, card, from);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The key stands for the DOM order the effect reads.
    layoutKey,
  ]);
  return (grid) => {
    const readPlaces = () => {
      placesRef.current = placesOf(grid);
    };
    gridRef.current = grid;
    readPlaces();
    // A resize moves cards by itself, so the places a later glide starts from are read again.
    const stopObserving = observeResize(grid, readPlaces);
    return () => {
      stopObserving();
      gridRef.current = null;
    };
  };
}
