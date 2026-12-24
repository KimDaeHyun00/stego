import {
  LIVE_SWARM_EVERYONE,
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  type LiveSwarmGroup,
} from "@stego-dev/contracts";
import {
  Background,
  BaseEdge,
  ConnectionMode,
  EdgeLabelRenderer,
  Handle,
  Panel,
  Position,
  ReactFlow,
  useReactFlow,
  ViewportPortal,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type Viewport,
} from "@xyflow/react";
import { part, plural, useGT } from "gt-react";
import { MinusIcon, PlusIcon, ScanIcon } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { botToneStyle, enableMotionAfterPaint } from "../bots/BotMessage";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { memberMark, type ShownMember, type ShownState, type Talk } from "./liveSwarm.logic";
import { MemberFace, MemberStanding, OwnerFace } from "./LiveSwarmPeople";
import { swarmLayout, type Box, type Side, type Way } from "./swarmLayout";
import type { LiveSwarmWords } from "./useLiveSwarmWords";

import "@xyflow/react/dist/base.css";
import "../Horizon.css";
import "./SwarmStage.css";

/** Someone on the stage at the moment that is shown. */
export type StagePerson = Pick<
  ShownMember,
  "handle" | "name" | "role" | "avatarHue" | "groupId" | "activity" | "heldBy" | "resumesAt"
> & {
  /** Null while it has not joined yet: its place is kept free. */
  readonly state: ShownState | null;
  readonly posts: number;
};

export interface StageWord {
  readonly seq: number;
  readonly from: string;
  readonly to: ReadonlyArray<string>;
  readonly body: string;
}

/** A card lights up once when its member says something, or when the words get there. */
interface Beat {
  readonly key: string;
  readonly tone: CSSProperties;
  readonly delay: number;
}

type PersonNode = Node<
  {
    readonly person: StagePerson;
    readonly look: "lead" | "roomy" | "snug";
    /** Everyone takes their place one after the other. */
    readonly order: number;
    readonly words: LiveSwarmWords;
    readonly ports: ReadonlySet<string>;
    readonly beats: ReadonlyArray<Beat>;
    readonly dimmed: boolean;
    readonly picked: boolean;
    readonly onPick: ((handle: string) => void) | undefined;
    readonly onPoint: (at: string | null) => void;
    readonly onReveal: (handle: string) => void;
  },
  "person"
>;

type OwnerNode = Node<
  {
    readonly name: string;
    readonly ports: ReadonlySet<string>;
    readonly beats: ReadonlyArray<Beat>;
    readonly dimmed: boolean;
  },
  "owner"
>;

type GroupNode = Node<
  {
    readonly name: string;
    readonly count: number;
    /** Somebody of it is there already. */
    readonly begun: boolean;
    readonly ports: ReadonlySet<string>;
  },
  "team"
>;

type LightNode = Node<Record<string, never>, "light">;

type LineEdge = Edge<
  {
    readonly way: Way;
    /** Null for a part of the chart itself. */
    readonly talk: Talk | null;
    readonly light: "lit" | "plain" | "faint";
    readonly tone: CSSProperties | undefined;
    /** How many posts went along it, once somebody looks at it. */
    readonly posts: number | null;
  },
  "line"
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

/** Where lines end at a card. Only the ones in use are drawn. */
function Ports({ used }: { readonly used: ReadonlySet<string> }) {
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

function Beats({ beats }: { readonly beats: ReadonlyArray<Beat> }) {
  return beats.map(({ delay, key, tone }) => (
    <span
      key={key}
      aria-hidden
      data-slot="swarm-beat"
      className="bot-tone"
      style={{ ...tone, animationDelay: `${delay}ms` }}
    />
  ));
}

const looks = {
  lead: { card: "gap-3 rounded-2xl px-3.5", face: "size-12" },
  roomy: { card: "gap-2.5 rounded-xl px-2.5", face: "size-9" },
  snug: { card: "gap-1.5 rounded-xl px-1.5", face: "size-7" },
} as const;

function PersonCard({
  data: { beats, dimmed, look, onPick, onPoint, onReveal, order, person, picked, ports, words },
}: NodeProps<PersonNode>) {
  const { state } = person;
  if (state === null) {
    return (
      <>
        <span className="block size-full rounded-xl border border-dashed border-foreground/15" />
        <Ports used={ports} />
      </>
    );
  }
  const shown = { ...person, state };
  const standing = words.member(shown);
  const { card, face } = looks[look];
  const className = cn(
    "relative flex size-full items-center text-start transition-opacity duration-200 motion-reduce:transition-none",
    card,
    dimmed && "opacity-40",
  );
  const style = { "--swarm-order": order } as CSSProperties;
  const content = (
    <>
      <MemberFace member={shown} className={face} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium text-foreground">{person.name}</span>
        {look === "snug" ? null : (
          <MemberStanding member={shown} words={words} className="gap-1.5" />
        )}
      </span>
      {look === "snug" ? <DotMatrix mark={memberMark(shown)} /> : null}
      <Beats beats={beats} />
    </>
  );
  return (
    <>
      {onPick === undefined ? (
        <span data-slot="swarm-card" className={className} style={style}>
          {content}
        </span>
      ) : (
        <button
          type="button"
          data-slot="swarm-card"
          aria-label={`${person.name}, ${standing}`}
          aria-pressed={picked}
          onClick={() => onPick(person.handle)}
          onPointerEnter={() => onPoint(person.handle)}
          onPointerLeave={() => onPoint(null)}
          onFocus={(event) => {
            onPoint(person.handle);
            if (event.currentTarget.matches(":focus-visible")) onReveal(person.handle);
          }}
          onBlur={() => onPoint(null)}
          className={cn(
            className,
            "pointer-events-auto cursor-pointer outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:ring-2 aria-pressed:ring-primary/60 aria-pressed:ring-inset",
          )}
          style={style}
        >
          {content}
        </button>
      )}
      <Ports used={ports} />
    </>
  );
}

function OwnerCard({ data: { beats, dimmed, name, ports } }: NodeProps<OwnerNode>) {
  return (
    <>
      <span
        data-slot="swarm-card"
        className={cn(
          "relative flex size-full items-center justify-center gap-1.5 rounded-full ps-1.5 pe-3 transition-opacity duration-200 motion-reduce:transition-none",
          dimmed && "opacity-40",
        )}
      >
        <OwnerFace className="size-5" />
        <span className="min-w-0 truncate text-xs font-medium text-foreground">{name}</span>
        <Beats beats={beats} />
      </span>
      <Ports used={ports} />
    </>
  );
}

function GroupFrame({ data: { begun, count, name, ports } }: NodeProps<GroupNode>) {
  return (
    <>
      <span
        className={cn(
          "flex size-full flex-col rounded-2xl border transition-colors duration-500 motion-reduce:transition-none",
          begun
            ? "border-foreground/8 bg-foreground/2.5"
            : "border-dashed border-foreground/12 bg-transparent",
        )}
      >
        <span className="flex h-8.5 shrink-0 items-center gap-2 px-3.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
          <span className="tabular-nums">{count}</span>
        </span>
      </span>
      <Ports used={ports} />
    </>
  );
}

/** The light the master stands in. */
function Light() {
  return <span data-slot="swarm-light" className="block size-full" />;
}

function Line({ data }: EdgeProps<LineEdge>) {
  const { light, posts, talk, tone, way } = data!;
  return (
    <>
      <BaseEdge
        path={way.path}
        interactionWidth={talk === null ? 0 : 18}
        strokeLinecap="round"
        style={{
          ...tone,
          strokeWidth:
            talk === null ? 1.5 : 1.25 + Math.min(2.25, Math.log2(talk.there + talk.back) / 2),
        }}
        data-slot="swarm-line"
        data-light={light}
        data-chart={talk === null || undefined}
        className={cn(
          "transition-[stroke,stroke-width] duration-200 motion-reduce:transition-none",
          tone !== undefined && "bot-tone",
        )}
      />
      {posts === null ? null : (
        <EdgeLabelRenderer>
          <span
            aria-hidden
            className="absolute z-2 flex h-5 min-w-5 items-center justify-center rounded-full border border-foreground/10 bg-card px-1.5 text-2xs font-medium text-foreground tabular-nums shadow-xs motion-safe:animate-label-in"
            style={{
              transform: `translate(-50%, -50%) translate(${way.middle.x}px, ${way.middle.y}px)`,
            }}
          >
            {posts}
          </span>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { person: PersonCard, owner: OwnerCard, team: GroupFrame, light: Light };
const edgeTypes = { line: Line };
/** Everything here is told by the cards themselves, so nothing is a "node" to assistive technology. */
const unnamed = { "aria-roledescription": undefined };
const hidden = { "aria-hidden": true, "aria-roledescription": undefined } as const;

/** Closer, farther, and all of it again. */
function StageControls({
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

/** What is said, or who somebody is, under the team. */
function Caption({
  names,
  more,
  text,
  leaves,
  covered,
  onOpen,
}: {
  readonly names: string;
  readonly more: string;
  readonly text: string | null;
  /** Goes by itself once there was time to read it. */
  readonly leaves?: boolean;
  /** Something else is told right now. */
  readonly covered?: boolean;
  readonly onOpen?: (() => void) | undefined;
}) {
  const content = (
    <>
      <span className="block truncate text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{names}</span>
        {` ${more}`}
      </span>
      {text === null ? null : (
        <span className="line-clamp-2 text-xs leading-4.5 wrap-anywhere text-foreground">
          {text}
        </span>
      )}
    </>
  );
  const className =
    "block w-full rounded-2xl dropdown-glass px-4 py-2 text-start transition-[opacity,translate] duration-300 ease-spring starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none";
  return (
    <div
      data-slot="swarm-caption"
      data-leaves={leaves || undefined}
      className={cn(
        "absolute inset-x-0 bottom-3 z-5 mx-auto w-fit max-w-[min(28rem,calc(100%-7.5rem))]",
        covered && "invisible",
      )}
    >
      {onOpen === undefined ? (
        <span className={className}>{content}</span>
      ) : (
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            className,
            "cursor-pointer outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          )}
        >
          {content}
        </button>
      )}
    </div>
  );
}

interface StageProps {
  readonly people: ReadonlyArray<StagePerson>;
  readonly groups: ReadonlyArray<LiveSwarmGroup>;
  readonly talks: ReadonlyArray<Talk>;
  /** What is being said right now. Each of them travels once. */
  readonly said: ReadonlyArray<StageWord>;
  /** The words written out under the team. */
  readonly bubble: StageWord | null;
  readonly bubbleLeaves: boolean;
  readonly words: LiveSwarmWords;
  readonly nameOf: (handle: string) => string;
  readonly pickedHandle?: string | null;
  readonly onPick?: (handle: string) => void;
  readonly onOpenPost?: (seq: number) => void;
}

/**
 * The swarm as a team chart: the owner, the master below, and its people in their groups. Lines
 * beside the chart are conversations that grow with each post. It shows one moment, now or any
 * earlier one, and without `onPick` it is only a picture.
 */
export function SwarmStage({
  children,
  ...stage
}: StageProps & {
  /** What stands over it while nobody is there yet. */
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
      {size === null || size.width === 0 || size.height === 0 ? null : (
        <Canvas {...stage} width={size.width} height={size.height} />
      )}
      {children}
    </div>
  );
}

const isRoot = (handle: string) => handle === LIVE_SWARM_LEAD || handle === LIVE_SWARM_OWNER;
const groupNode = (id: string) => `group:${id}`;
const postsIn = (talks: ReadonlyArray<Talk>) =>
  talks.reduce((sum, talk) => sum + talk.there + talk.back, 0);
/** How long words take from one card to another. */
const travels = (way: Way | null) => (way === null ? 0 : Math.min(1_150, 380 + way.length * 0.9));

const LIGHT = { width: 760, height: 420 };
const IN_SIGHT = 16;

function Canvas({
  people,
  groups,
  talks,
  said,
  bubble,
  bubbleLeaves,
  words,
  nameOf,
  pickedHandle = null,
  onPick,
  onOpenPost,
  width,
  height,
}: StageProps & { readonly width: number; readonly height: number }) {
  const gt = useGT();
  /** Someone's handle, or the key of a conversation. */
  const [pointed, setPointed] = useState<string | null>(null);
  /** Where the reader moved the picture to. Until then all of it is in sight. */
  const [view, setView] = useState<Viewport | null>(null);
  const layout = swarmLayout({ members: people, groups, width, height });
  const { x, y, zoom } = view ?? layout.view;
  const picture = onPick === undefined;

  const focus = pointed ?? pickedHandle;
  const pointedTalk = talks.find((talk) => talk.key === pointed);
  const inFocus = talks.filter(
    (talk) => talk.key === focus || talk.one === focus || talk.other === focus,
  );
  const partners = new Set(inFocus.flatMap((talk) => [talk.one, talk.other]));
  const dimmed = (handle: string) => focus !== null && handle !== focus && !partners.has(handle);
  const joined = new Set(
    people.flatMap((person) => (person.state === null ? [] : [person.handle])),
  );
  const toneOf = (handle: string): CSSProperties => {
    const person = people.find((one) => one.handle === handle);
    // The owner is nobody's bot, so what they say has the color of what the reader selects.
    return person === undefined
      ? ({ "--bot-accent": "var(--primary)" } as CSSProperties)
      : botToneStyle(person.avatarHue);
  };
  /** Someone's conversations have their color. */
  const focusTone = focus === null || pointedTalk !== undefined ? undefined : toneOf(focus);

  const ports = new Map<string, Set<string>>();
  const lines: Array<LineEdge> = [];
  const connect = (
    source: string,
    target: string,
    way: Way,
    talk: Talk | null,
    /** The conversations in focus that go along it. */
    about: ReadonlyArray<Talk>,
    begun = true,
  ) => {
    const [from, to] = way.sides;
    ports.set(source, (ports.get(source) ?? new Set()).add(from));
    ports.set(target, (ports.get(target) ?? new Set()).add(to));
    const lit = about.length > 0;
    lines.push({
      // A line that runs elsewhere is a new one: it fades in where it is now.
      id: `${source}>${target}|${way.path}`,
      type: "line",
      source,
      target,
      sourceHandle: from,
      targetHandle: to,
      zIndex: lit ? 2 : 1,
      domAttributes: hidden,
      data: {
        way,
        talk,
        light: lit ? "lit" : focus === null && begun ? "plain" : "faint",
        tone: lit ? focusTone : undefined,
        posts: lit ? postsIn(about) : null,
      },
    });
  };
  const trunk = layout.way(LIVE_SWARM_OWNER, LIVE_SWARM_LEAD);
  if (trunk !== null)
    connect(
      LIVE_SWARM_OWNER,
      LIVE_SWARM_LEAD,
      trunk,
      null,
      inFocus.filter((talk) => talk.one === LIVE_SWARM_OWNER || talk.other === LIVE_SWARM_OWNER),
    );
  for (const { group, handles, way } of layout.branches)
    connect(
      LIVE_SWARM_LEAD,
      group === null ? handles[0]! : groupNode(group.id),
      way,
      null,
      inFocus.filter(
        ({ one, other }) =>
          (isRoot(one) && handles.includes(other)) || (isRoot(other) && handles.includes(one)),
      ),
      handles.some((handle) => joined.has(handle)),
    );
  for (const talk of talks) {
    if (isRoot(talk.one) || isRoot(talk.other)) continue;
    const way = layout.way(talk.one, talk.other);
    if (way !== null)
      connect(talk.one, talk.other, way, talk, inFocus.includes(talk) ? [talk] : []);
  }

  const trips = said.flatMap((word) =>
    word.to.flatMap((to) => {
      const way = to === LIVE_SWARM_EVERYONE ? null : layout.way(word.from, to);
      const ways =
        to === LIVE_SWARM_EVERYONE ? layout.waysToAll(word.from) : way === null ? [] : [way];
      return ways.map((one, index) => ({
        key: `${word.seq}>${to}>${index}`,
        way: one,
        tone: toneOf(word.from),
      }));
    }),
  );
  const beatsOf = (handle: string): ReadonlyArray<Beat> =>
    said.flatMap((word) => {
      const hears = word.to.includes(handle) || word.to.includes(LIVE_SWARM_EVERYONE);
      if (handle !== word.from && !hears) return [];
      return [
        {
          key: String(word.seq),
          tone: toneOf(word.from),
          delay: handle === word.from ? 0 : travels(layout.way(word.from, handle)) * 0.85,
        },
      ];
    });
  /** Brings a card back into sight once the keyboard gets there. */
  const reveal = (handle: string) => {
    const card = layout.cards.get(handle);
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
    if (next.x !== x || next.y !== y) setView(next);
  };

  const none: ReadonlySet<string> = new Set();
  const place = ({ height: tall, width: wide, x: left, y: top }: Box) => ({
    position: { x: left, y: top },
    width: wide,
    height: tall,
    // Known in advance. React Flow would measure them again after each change, without any lines.
    handles: ends.flatMap(({ position, side, x: along, y: down }) =>
      (["source", "target"] as const).map((type) => ({
        id: side,
        type,
        position,
        x: along * wide,
        y: down * tall,
      })),
    ),
    domAttributes: unnamed,
  });
  const lead = layout.cards.get(LIVE_SWARM_LEAD)!;
  const nodes: Array<PersonNode | OwnerNode | GroupNode | LightNode> = [
    {
      id: "light",
      type: "light",
      ...place({
        ...LIGHT,
        x: lead.x + (lead.width - LIGHT.width) / 2,
        y: lead.y + (lead.height - LIGHT.height) / 2,
      }),
      zIndex: -1,
      data: {},
    },
    {
      id: LIVE_SWARM_OWNER,
      type: "owner",
      ...place(layout.cards.get(LIVE_SWARM_OWNER)!),
      zIndex: 3,
      data: {
        name: nameOf(LIVE_SWARM_OWNER),
        ports: ports.get(LIVE_SWARM_OWNER) ?? none,
        beats: beatsOf(LIVE_SWARM_OWNER),
        dimmed: dimmed(LIVE_SWARM_OWNER),
      },
    },
    ...layout.frames.map((frame): GroupNode => {
      const id = groupNode(frame.group.id);
      return {
        id,
        type: "team",
        ...place(frame),
        zIndex: 0,
        data: {
          name: frame.group.name,
          count: frame.count,
          begun: people.some((one) => one.groupId === frame.group.id && joined.has(one.handle)),
          ports: ports.get(id) ?? none,
        },
      };
    }),
    ...people.flatMap((person, order): ReadonlyArray<PersonNode> => {
      const box = layout.cards.get(person.handle);
      if (box === undefined) return [];
      return [
        {
          id: person.handle,
          type: "person",
          ...place(box),
          zIndex: 3,
          data: {
            person,
            look: person.handle === LIVE_SWARM_LEAD ? "lead" : layout.roomy ? "roomy" : "snug",
            order,
            words,
            ports: ports.get(person.handle) ?? none,
            beats: beatsOf(person.handle),
            dimmed: dimmed(person.handle),
            picked: person.handle === pickedHandle,
            onPick,
            onPoint: setPointed,
            onReveal: reveal,
          },
        },
      ];
    }),
  ];

  const count = (posts: number) =>
    gt`${plural(
      { count: posts },
      {
        one: part`${{ count: posts }} post`,
        other: part`${{ count: posts }} posts`,
      },
    )}`;
  const pointedPerson = people.find((one) => one.handle === pointed);
  /** Told under the team, where it covers nobody. */
  const about =
    pointedTalk !== undefined
      ? {
          names: [nameOf(pointedTalk.one), nameOf(pointedTalk.other)].join(" ↔ "),
          more: count(postsIn([pointedTalk])),
          text: compactBotPreviewText(pointedTalk.latest.body),
        }
      : pointedPerson !== undefined && pointedPerson.state !== null
        ? {
            names: pointedPerson.name,
            more: [
              words.member({ ...pointedPerson, state: pointedPerson.state }),
              count(pointedPerson.posts),
            ].join(" · "),
            text: pointedPerson.role || null,
          }
        : null;
  const wholeInSight = layout.view.zoom === layout.whole.zoom;

  return (
    <ReactFlow
      ref={enableMotionAfterPaint}
      data-slot="swarm-stage"
      data-fits={view === null || undefined}
      aria-label={gt`Who talks to whom`}
      nodes={nodes}
      edges={lines}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      width={width}
      height={height}
      viewport={{ x, y, zoom }}
      onViewportChange={setView}
      minZoom={Math.min(0.3, layout.whole.zoom)}
      maxZoom={1.75}
      connectionMode={ConnectionMode.Loose}
      nodesDraggable={false}
      nodesConnectable={false}
      nodesFocusable={false}
      edgesFocusable={false}
      elementsSelectable={false}
      disableKeyboardA11y
      deleteKeyCode={null}
      selectionKeyCode={null}
      multiSelectionKeyCode={null}
      panActivationKeyCode={null}
      panOnDrag={!picture}
      panOnScroll={!picture}
      zoomOnPinch={!picture}
      zoomOnDoubleClick={false}
      preventScrolling={!picture}
      attributionPosition="bottom-left"
      onEdgeMouseEnter={(_, line) => setPointed(line.data?.talk?.key ?? null)}
      onEdgeMouseLeave={() => setPointed(null)}
      onEdgeClick={(_, line) => {
        const talk = line.data?.talk;
        if (talk) onOpenPost?.(talk.latest.seq);
      }}
    >
      {picture ? null : <Background gap={22} size={1.5} />}
      <ViewportPortal>
        <svg aria-hidden data-slot="swarm-words">
          {trips.map(({ key, tone, way }) => (
            <path
              key={key}
              d={way.path}
              pathLength={way.length}
              data-slot="swarm-word"
              className="bot-tone"
              style={
                {
                  ...tone,
                  "--swarm-way": way.length,
                  animationDuration: `${travels(way)}ms`,
                } as CSSProperties
              }
            />
          ))}
        </svg>
      </ViewportPortal>
      {bubble === null ? null : (
        <Caption
          key={bubble.seq}
          names={nameOf(bubble.from)}
          more={`→ ${bubble.to.map(nameOf).join(", ")}`}
          text={compactBotPreviewText(bubble.body)}
          leaves={bubbleLeaves}
          covered={about !== null}
          onOpen={onOpenPost === undefined ? undefined : () => onOpenPost(bubble.seq)}
        />
      )}
      {about === null ? null : <Caption {...about} />}
      {picture ? null : (
        <StageControls
          fits={view === null && wholeInSight}
          onFit={() => setView(wholeInSight ? null : layout.whole)}
        />
      )}
    </ReactFlow>
  );
}
