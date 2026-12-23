import type { EnvironmentId } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { FlowDot, flowLinePath, type FlowLine } from "../FlowLine";
import { ScrollArea } from "../ui/scroll-area";
import { BotAvatar, type BotFace } from "./BotAvatar";
import { WorkElapsed } from "./BotLiveTurn";
import { botToneStyle, enableMotionAfterPaint } from "./BotMessage";
import { SwarmJobMark, SwarmStageMark } from "./BotSwarmPhase";
import {
  isIdleSwarmJob,
  swarmJobNode,
  type SwarmJobState,
  type SwarmMapNodeKey,
  type SwarmMapShape,
  type SwarmStageState,
} from "./botSwarmRun.logic";
import { swarmWorkerFace } from "./botSwarmWorkers";
import { useSwarmJobWord } from "./useSwarmWords";

export interface SwarmMapWorker {
  readonly id: string;
  /** What to call it when its id is not a name. */
  readonly label?: string;
  readonly hue: number;
  readonly state: SwarmJobState;
  /** Set while it works, for the clock under its name. */
  readonly since: string | null;
  /** How long it took, once it is over. */
  readonly took: string | null;
  /** Nobody stands here yet: the planner is still deciding who will. */
  readonly ghost?: boolean;
}

/** Pixels of one map. A big team gets lower chips, so that it still fits on a screen. */
const ROOMY = { row: 60, chip: 44 };
const DENSE = { row: 42, chip: 32 };
const COLUMN_MIN = 128;
const COLUMN_MAX = 216;
/** From this width on, a chip has room for the face of whoever works on it. */
const COLUMN_FACES = 164;
/** The room between two chips, which the lines run through. */
const GAP = 32;
const MAX_ROOMY_ROWS = 3;

type Line = {
  readonly key: string;
  readonly at: FlowLine;
  /** The work before this line is done. */
  readonly lit: boolean;
  /** Someone is working on what came along it. */
  readonly flowing: boolean;
  readonly broken: boolean;
  readonly dashed: boolean;
};

function MapLines({
  lines,
  width,
  height,
}: {
  readonly lines: ReadonlyArray<Line>;
  readonly width: number;
  readonly height: number;
}) {
  return (
    <>
      <svg aria-hidden width={width} height={height} fill="none" className="absolute inset-0">
        {lines.map((line) => (
          <path
            key={line.key}
            d={flowLinePath(line.at)}
            strokeWidth={1.25}
            strokeDasharray={line.dashed ? "3 4" : undefined}
            className={cn(
              "transition-[stroke] duration-500 motion-reduce:transition-none",
              line.broken
                ? "stroke-error/50"
                : line.lit
                  ? "stroke-foreground/35"
                  : "stroke-foreground/15",
            )}
          />
        ))}
      </svg>
      {lines.map((line, index) =>
        line.flowing ? (
          <FlowDot
            key={line.key}
            small
            line={line.at}
            delay={(index % 5) * 260}
            className="bg-bot"
          />
        ) : null,
      )}
    </>
  );
}

/** Where one of them stands. It glides when the map changes shape, and steps in when it is new. */
function MapSpot({
  x,
  y,
  width,
  height,
  column,
  children,
}: {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly column: number;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="absolute top-0 left-0 flex transition-[translate,width] duration-500 ease-drawer motion-reduce:transition-none"
      style={{ width, height, translate: `${x}px ${y}px` }}
    >
      <div
        className="flex min-w-0 flex-1 transition-[opacity,translate] duration-400 ease-drawer starting:-translate-x-2 starting:opacity-0 motion-reduce:transition-none"
        style={{ transitionDelay: `${column * 70}ms` }}
      >
        {children}
      </div>
    </div>
  );
}

const chipClassName =
  "flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-(--glass-line) bg-card px-2 text-start";

function ChipText({
  children,
  state = null,
  quiet = false,
}: {
  readonly children: ReactNode;
  /** How it stands, on a line of its own so that the name keeps the whole width. */
  readonly state?: ReactNode;
  readonly quiet?: boolean;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span
        className={cn(
          "truncate text-xs leading-4 font-medium",
          quiet ? "text-muted-foreground" : "text-foreground",
        )}
      >
        {children}
      </span>
      {state === null ? null : (
        <span className="flex h-4 items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
          {state}
        </span>
      )}
    </span>
  );
}

function Worker({
  worker,
  face,
  dense,
  picked,
  environmentId,
  onPick,
}: {
  readonly worker: SwarmMapWorker;
  readonly face: boolean;
  readonly dense: boolean;
  readonly picked: boolean;
  readonly environmentId: EnvironmentId | null;
  readonly onPick: ((id: string) => void) | undefined;
}) {
  const word = useSwarmJobWord()(worker.state);
  const idle = isIdleSwarmJob(worker.state);
  const working = worker.state === "working";
  const time =
    working && worker.since !== null && environmentId !== null ? (
      <WorkElapsed startedAt={worker.since} environmentId={environmentId} />
    ) : (
      worker.took
    );
  const content = (
    <>
      {face ? (
        <span className={cn("flex shrink-0", idle && "opacity-55 grayscale-50")}>
          <BotAvatar
            hue={worker.hue}
            face={swarmWorkerFace(worker.state)}
            still={!working}
            className={dense ? "size-5" : "size-6"}
          />
        </span>
      ) : null}
      <ChipText
        quiet={idle}
        state={
          dense || worker.state === "planned" ? null : (
            <>
              <SwarmJobMark state={worker.state} />
              {time}
            </>
          )
        }
      >
        {worker.label ?? worker.id}
      </ChipText>
      {dense ? <SwarmJobMark state={worker.state} /> : null}
    </>
  );
  if (onPick === undefined) {
    return (
      <div style={botToneStyle(worker.hue)} className={cn("bot-tone", chipClassName)}>
        {content}
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-pressed={picked}
      aria-label={`${worker.id}, ${word}`}
      onClick={() => onPick(worker.id)}
      style={botToneStyle(worker.hue)}
      className={cn(
        "bot-tone cursor-pointer outline-hidden transition-colors duration-150 hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-pressed:border-foreground/35 motion-reduce:transition-none",
        chipClassName,
      )}
    >
      {content}
    </button>
  );
}

/**
 * The team at work, drawn as it is planned: the master hands jobs out on the left, each column
 * works at the same time, and everything comes together on the right.
 */
export function BotSwarmMap({
  shape,
  workers,
  masterHue,
  masterFace,
  masterLabel,
  merge,
  pickedId = null,
  environmentId = null,
  onPick,
  className,
}: {
  readonly shape: SwarmMapShape;
  readonly workers: ReadonlyArray<SwarmMapWorker>;
  readonly masterHue: number;
  readonly masterFace: BotFace;
  readonly masterLabel: string;
  readonly merge: SwarmStageState;
  readonly pickedId?: string | null;
  readonly environmentId?: EnvironmentId | null;
  readonly onPick?: ((id: string) => void) | undefined;
  readonly className?: string;
}) {
  const gt = useGT();
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- the lines are drawn in pixels between the chips, so the map has to know how wide it is
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    const measure = () => setWidth(frame.clientWidth);
    measure();
    return observeResize(frame, measure);
  }, []);
  const dense = shape.rows > MAX_ROOMY_ROWS;
  const size = dense ? DENSE : ROOMY;
  // The outer chips end at the edges of the map, so the gap is only between columns.
  const columnWidth =
    width === null
      ? COLUMN_MIN
      : Math.min(COLUMN_MAX, Math.max(COLUMN_MIN, Math.floor((width + GAP) / shape.columns)));
  const chipWidth = columnWidth - GAP;
  const face = columnWidth >= COLUMN_FACES;
  const mapWidth = columnWidth * shape.columns - GAP;
  const height = shape.rows * size.row - (size.row - size.chip);
  const byKey = new Map(workers.map((worker) => [swarmJobNode(worker.id), worker]));
  const busy = workers.find((worker) => worker.state === "working");
  const busyColumn = shape.cells.get(
    busy === undefined ? (merge === "active" ? "merge" : "plan") : swarmJobNode(busy.id),
  )?.column;
  const busyX = busyColumn === undefined ? 0 : busyColumn * columnWidth + chipWidth / 2;
  const clipped = width !== null && mapWidth > width;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- a map wider than its place follows whoever works now, which only its scroller can do
  useEffect(() => {
    if (!clipped) return;
    const viewport = frameRef.current?.querySelector('[data-slot="scroll-area-viewport"]');
    viewport?.scrollTo({
      left: busyX - viewport.clientWidth / 2,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
  }, [clipped, busyX]);

  const lines = shape.edges.flatMap(({ from, to }): ReadonlyArray<Line> => {
    const start = shape.cells.get(from);
    const end = shape.cells.get(to);
    if (start === undefined || end === undefined) return [];
    const source = byKey.get(from);
    const target = byKey.get(to);
    const middle = (row: number) => row * size.row + size.chip / 2;
    const begun = target !== undefined && target.state !== "planned" && target.state !== "waiting";
    return [
      {
        key: `${from}>${to}`,
        at: {
          x1: start.column * columnWidth + chipWidth,
          y1: middle(start.row),
          x2: end.column * columnWidth,
          y2: middle(end.row),
        },
        lit:
          source === undefined
            ? begun && target.state !== "dropped"
            : source.state === "done" && (to !== "merge" || merge !== "failed"),
        flowing: to === "merge" ? merge === "active" : target?.state === "working",
        broken: source?.state === "failed" || source?.state === "blocked",
        dashed: target?.state === "planned" || source?.state === "planned",
      },
    ];
  });

  const spot = (key: SwarmMapNodeKey) => {
    const cell = shape.cells.get(key)!;
    return {
      x: cell.column * columnWidth,
      y: cell.row * size.row,
      width: chipWidth,
      height: size.chip,
      column: cell.column,
    };
  };

  return (
    <div ref={frameRef} dir="ltr" className={cn("min-w-0", className)}>
      <ScrollArea
        hideScrollbars
        scrollFade
        chainVerticalScroll
        focusRing={false}
        radius="none"
        className="h-auto"
      >
        <div
          ref={enableMotionAfterPaint}
          role="group"
          aria-label={gt`Map of the jobs`}
          className="relative mx-auto my-0.5"
          style={{ width: mapWidth, height, visibility: width === null ? "hidden" : undefined }}
        >
          <div ref={observeVisibleAnimation} className="absolute inset-0">
            <MapLines lines={lines} width={mapWidth} height={height} />
          </div>
          <MapSpot {...spot("plan")}>
            <div className={chipClassName}>
              {face ? (
                <BotAvatar
                  hue={masterHue}
                  face={masterFace}
                  className={dense ? "size-5" : "size-6"}
                />
              ) : null}
              <ChipText>{masterLabel}</ChipText>
            </div>
          </MapSpot>
          {workers.map((worker, index) => {
            const key = swarmJobNode(worker.id);
            if (!shape.cells.has(key)) return null;
            return worker.ghost === true ? (
              <MapSpot key={`ghost:${worker.id}`} {...spot(key)}>
                <span
                  aria-hidden
                  className="flex-1 rounded-lg border border-dashed border-foreground/18 motion-safe:animate-skeleton"
                  style={{ animationDelay: `${index * 220}ms` }}
                />
              </MapSpot>
            ) : (
              <MapSpot key={worker.id} {...spot(key)}>
                <Worker
                  worker={worker}
                  face={face}
                  dense={dense}
                  picked={pickedId === worker.id}
                  environmentId={environmentId}
                  onPick={onPick}
                />
              </MapSpot>
            );
          })}
          {shape.cells.has("merge") ? (
            <MapSpot {...spot("merge")}>
              <div className={chipClassName}>
                <ChipText
                  quiet={merge === "todo"}
                  state={
                    dense || merge === "todo" ? null : <SwarmStageMark id="merge" state={merge} />
                  }
                >
                  {gt({ context: "last stage of a swarm, bringing branches together" })`Merge`}
                </ChipText>
                {dense ? <SwarmStageMark id="merge" state={merge} /> : null}
              </div>
            </MapSpot>
          ) : null}
        </div>
      </ScrollArea>
    </div>
  );
}
