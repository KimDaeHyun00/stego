import {
  Background,
  BackgroundVariant,
  BaseEdge,
  ConnectionMode,
  Handle,
  Panel,
  Position,
  useReactFlow,
  type CoordinateExtent,
  type Node,
  type NodeProps,
  type Viewport,
} from "@xyflow/react";
import { useGT } from "gt-react";
import { MinusIcon, PlusIcon, ScanIcon } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { Box, Shown, Side } from "./swarmLayout";

import "@xyflow/react/dist/base.css";
import "../Horizon.css";
import "./SwarmStage.css";

export type LightNode = Node<Record<string, never>, "light" | "rings">;
export type GlowNode = Node<
  { readonly tone: CSSProperties; readonly works: boolean; readonly lit: boolean },
  "glow"
>;

const ends: ReadonlyArray<{
  readonly side: Side;
  readonly position: Position;
  readonly x: number;
  readonly y: number;
}> = [
  { side: "top", position: Position.Top, x: 0.5, y: 0 },
  { side: "right", position: Position.Right, x: 1, y: 0.5 },
  { side: "bottom", position: Position.Bottom, x: 0.5, y: 1 },
  { side: "left", position: Position.Left, x: 0, y: 0.5 },
];

/** Where lines end at a card, for every card: React Flow drops the lines of one without. Only the ones in use are drawn. */
export function Ports({ used }: { readonly used: ReadonlySet<string> }) {
  return ends.map(({ position, side }) => (
    <Handle
      key={side}
      id={side}
      type="source"
      position={position}
      isConnectable={false}
      data-used={used.has(side) || undefined}
    />
  ));
}

/** Everything here is told by the cards themselves, so nothing is a "node" to assistive technology. */
const unnamed = { "aria-roledescription": undefined };
export const hidden = { "aria-hidden": true, "aria-roledescription": undefined } as const;

export const placed = ({ height, width, x: left, y: top }: Box) => ({
  position: { x: left, y: top },
  width,
  height,
  // Known in advance. React Flow would measure them again after each change, without any lines.
  handles: ends.flatMap(({ position, side, x, y }) =>
    (["source", "target"] as const).map((type) => ({
      id: side,
      type,
      position,
      x: x * width,
      y: y * height,
    })),
  ),
  domAttributes: unnamed,
});

/** A part of the chart itself, or with `width` a conversation, which can be pointed at. */
export function StageLine({
  path,
  light,
  tone,
  width,
}: {
  readonly path: string;
  readonly light: "lit" | "plain" | "faint";
  readonly tone: CSSProperties | undefined;
  readonly width?: number | undefined;
}) {
  return (
    <BaseEdge
      path={path}
      interactionWidth={width === undefined ? 0 : 18}
      strokeLinecap="round"
      style={{ ...tone, strokeWidth: width ?? 1.5 }}
      data-slot="swarm-line"
      data-light={light}
      data-chart={width === undefined || undefined}
      className={cn(
        "transition-[stroke,stroke-width] duration-200 motion-reduce:transition-none",
        tone !== undefined && "bot-tone",
      )}
    />
  );
}

/** On the ground behind a card, and as large as this. */
const behind = (card: Box, width: number, height: number) => ({
  ...placed({
    width,
    height,
    x: card.x + (card.width - width) / 2,
    y: card.y + (card.height - height) / 2,
  }),
  zIndex: -1,
});

/** The light the master stands in, so it lies at the foot of the card. */
export const lightAround = (card: Box): LightNode => ({
  id: "light",
  type: "light",
  ...behind({ ...card, y: card.y + card.height / 2 }, 760, 420),
  data: {},
});

/** Rings that go out from the master and fade, after Magic UI's Ripple (MIT). They stand still. */
export const ringsAround = (card: Box): LightNode => ({
  id: "rings",
  type: "rings",
  ...behind(card, 1480, 1480),
  data: {},
});

/** Light in a bot's own color, for while it works or is pointed at. */
export const glowBehind = (id: string, card: Box, data: GlowNode["data"]): GlowNode => ({
  id: `glow:${id}`,
  type: "glow",
  ...behind(card, card.width + 280, card.height + 240),
  data,
});

const Light = () => <span data-slot="swarm-light" className="block size-full" />;

const Rings = () => (
  <svg aria-hidden data-slot="swarm-rings" className="block size-full">
    {[196, 344, 520, 728].map((radius) => (
      <circle key={radius} cx="50%" cy="50%" r={radius} />
    ))}
  </svg>
);

const Glow = ({ data: { lit, tone, works } }: NodeProps<GlowNode>) => (
  <span
    ref={works ? observeVisibleAnimation : undefined}
    data-slot="swarm-glow"
    data-works={works || undefined}
    data-lit={lit || undefined}
    style={tone}
    className="bot-tone block size-full"
  />
);

export const lightTypes = { light: Light, rings: Rings, glow: Glow };

/** What the picture hangs in front of: colored air, and a grid that moves with the cards. */
export const StageBackdrop = () => (
  <>
    <div aria-hidden data-slot="swarm-air" />
    <Background id="dots" gap={22} size={1.5} />
    {/* A cross on every fifth dot: half a gap less half a dot moves it there. */}
    <Background id="crosses" variant={BackgroundVariant.Cross} gap={110} offset={10.25} size={8} />
  </>
);

/** Draws the picture as soon as it is known how much room there is. */
export function StageFrame({
  render,
  children,
}: {
  readonly render: (size: { readonly width: number; readonly height: number }) => ReactNode;
  /** What stands over it. */
  readonly children?: ReactNode;
}) {
  const [size, setSize] = useState<{ readonly width: number; readonly height: number } | null>(
    null,
  );
  const attach = (frame: HTMLDivElement | null) => {
    if (frame === null) return;
    const measure = () => {
      const { clientHeight: height, clientWidth: width } = frame;
      setSize((before) =>
        before?.width === width && before.height === height ? before : { width, height },
      );
    };
    measure();
    return observeResize(frame, measure);
  };
  return (
    <div ref={attach} className="relative size-full min-h-0 overflow-hidden">
      {size === null || size.width === 0 || size.height === 0 ? null : render(size)}
      {children}
    </div>
  );
}

const IN_SIGHT = 16;

/** What part of the picture is in sight, and React Flow's own settings: buttons, not an editor. */
export function useStageView({
  cards,
  height,
  view,
  whole,
  width,
}: Shown & {
  readonly cards: ReadonlyMap<string, Box>;
  readonly width: number;
  readonly height: number;
}) {
  /** Where the reader moved the picture to. Until then all of it is in sight. */
  const [moved, setMoved] = useState<Viewport | null>(null);
  const { x, y, zoom } = moved ?? view;
  const wholeInSight = view.zoom === whole.zoom;
  /** It can be moved until its edge is in the middle, so that it never gets lost. */
  const [across, down] = [width / 2 / zoom, height / 2 / zoom];
  const translateExtent: CoordinateExtent = [
    [-whole.x / whole.zoom - across, -whole.y / whole.zoom - down],
    [(width - whole.x) / whole.zoom + across, (height - whole.y) / whole.zoom + down],
  ];
  /** Brings a card back into sight once the keyboard gets there. */
  const reveal = (id: string) => {
    const card = cards.get(id);
    if (card === undefined) return;
    const shift = (at: number, size: number, from: number, room: number) =>
      from +
      Math.max(0, IN_SIGHT - (at * zoom + from)) -
      Math.max(0, (at + size) * zoom + from - (room - IN_SIGHT));
    const next = {
      x: shift(card.x, card.width, x, width),
      y: shift(card.y, card.height, y, height),
      zoom,
    };
    if (next.x !== x || next.y !== y) setMoved(next);
  };
  return {
    reveal,
    controls: {
      fits: moved === null && wholeInSight,
      onFit: () => setMoved(wholeInSight ? null : whole),
    },
    flow: {
      "data-slot": "swarm-stage",
      "data-fits": moved === null || undefined,
      width,
      height,
      viewport: { x, y, zoom },
      onViewportChange: setMoved,
      translateExtent,
      minZoom: Math.min(0.3, whole.zoom),
      maxZoom: 1.75,
      connectionMode: ConnectionMode.Loose,
      nodesDraggable: false,
      nodesConnectable: false,
      nodesFocusable: false,
      edgesFocusable: false,
      elementsSelectable: false,
      disableKeyboardA11y: true,
      deleteKeyCode: null,
      selectionKeyCode: null,
      multiSelectionKeyCode: null,
      panActivationKeyCode: null,
      zoomOnDoubleClick: false,
      attributionPosition: "bottom-left",
    } as const,
  };
}

/** Closer, farther, and all of it again. */
export function StageControls({
  fits,
  onFit,
}: {
  /** All of it is in sight already. */
  readonly fits: boolean;
  readonly onFit: () => void;
}) {
  const gt = useGT();
  const { zoomIn, zoomOut } = useReactFlow();
  const controls = [
    {
      label: gt`Zoom in`,
      icon: PlusIcon,
      disabled: false,
      act: () => void zoomIn({ duration: 180 }),
    },
    {
      label: gt`Zoom out`,
      icon: MinusIcon,
      disabled: false,
      act: () => void zoomOut({ duration: 180 }),
    },
    { label: gt`Show the whole team`, icon: ScanIcon, disabled: fits, act: onFit },
  ];
  return (
    <Panel
      position="bottom-right"
      className="m-3 flex flex-col rounded-xl border border-foreground/8 surface-glass p-0.5 shadow-xs"
    >
      {controls.map(({ act, disabled, icon: Icon, label }) => (
        <SharedTooltipTrigger
          key={label}
          render={
            <Button
              size="icon-sm"
              variant="ghost-muted"
              aria-label={label}
              disabled={disabled}
              onClick={act}
            />
          }
          side="left"
          label={label}
        >
          <Icon aria-hidden />
        </SharedTooltipTrigger>
      ))}
    </Panel>
  );
}
