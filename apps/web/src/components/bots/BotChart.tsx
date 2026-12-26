import type { Bot, BotSuggestion, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  NodeToolbar,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type OnNodeDrag,
} from "@xyflow/react";
import { T, useGT } from "gt-react";
import { GripVerticalIcon, PlusIcon } from "lucide-react";
import { useRef, useState, type CSSProperties, type MouseEvent } from "react";

import { openContextMenu } from "~/contextMenuActions";
import { isElectron } from "~/env";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { useCanAddChief, type BotActivity } from "~/state/bots";
import { OwnerFace } from "../swarm/LiveSwarmPeople";
import {
  glowBehind,
  hidden,
  lightAround,
  lightTypes,
  placed,
  Ports,
  ringsAround,
  StageBackdrop,
  StageControls,
  StageFrame,
  StageLine,
  useStageView,
  type LightNode,
} from "../swarm/Stage";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { BotAvatar } from "./BotAvatar";
import { botChartLayout, CHART_CHIEF, CHART_OWNER, type ChartLine } from "./botChartLayout";
import { botToneStyle, enableMotionAfterPaint } from "./BotMessage";
import { BotModelName } from "./BotModelName";
import { BotRoleTag, BotStatusMark, useBotRoleName, useBotStatusWord } from "./BotStatus";
import { cardUnder, dropOf } from "./botPlaces";
import { classifyBotStatus } from "./BotStatus.logic";
import { botTeams } from "./botTree";
import { useBotActivities } from "./useBotActivities";
import { useBotMenu } from "./useBotMenu";
import { useBotProjectName } from "./useBotProjectName";
import { useMoveBot } from "./useMoveBot";

/** What a card is to the one that is dragged: whom it goes to, or no place for it. */
type Drop = "here" | "closed" | null;

type BotNode = Node<
  {
    readonly bot: Bot;
    readonly activity: BotActivity | undefined;
    /** What it is in charge of. Null for one that has a captain, whose project it shares. */
    readonly area: string | null;
    /** Everyone takes their place one after the other. */
    readonly order: number;
    readonly environmentId: EnvironmentId;
    readonly ports: ReadonlySet<string>;
    readonly drop: Drop;
    /** What letting go of it does, while it is dragged over somebody. */
    readonly dropLabel: string | null;
    readonly onOpen: () => void;
    readonly onPoint: (pointed: boolean) => void;
    readonly onReveal: () => void;
  },
  "bot"
>;
type SeatNode = Node<
  {
    readonly ports: ReadonlySet<string>;
    readonly drop: Drop;
    readonly onAdd: () => void;
    readonly onMenu: (event: MouseEvent) => void;
  },
  "seat"
>;
type OwnerNode = Node<{ readonly ports: ReadonlySet<string>; readonly drop: Drop }, "owner">;
type GapNode = Node<Record<string, never>, "gap">;

type LineEdge = Edge<
  {
    readonly path: string;
    readonly light: "lit" | "plain" | "faint";
    readonly tone: CSSProperties | undefined;
  },
  "line"
>;

const looks = {
  chief: { card: "gap-3 rounded-2xl px-3.5", face: "size-12" },
  lead: { card: "gap-2.5 rounded-xl px-3", face: "size-10" },
  bot: { card: "gap-2 rounded-xl px-2.5", face: "size-8" },
} as const;

const dropLook = (drop: Drop) =>
  cn(
    "transition-opacity duration-150 motion-reduce:transition-none",
    drop === "closed" && "opacity-40",
    drop === "here" && "ring-2 ring-primary",
  );

function BotCard({
  draggable,
  data: {
    activity,
    area,
    bot,
    drop,
    dropLabel,
    environmentId,
    onOpen,
    onPoint,
    onReveal,
    order,
    ports,
  },
}: NodeProps<BotNode>) {
  const roleName = useBotRoleName()(bot.role);
  const status = classifyBotStatus(activity);
  const word = useBotStatusWord()(status);
  const openMenu = useBotMenu(environmentId);
  const { card, face } = looks[bot.role === "chief" ? "chief" : area === null ? "bot" : "lead"];
  return (
    <>
      <button
        type="button"
        data-slot="swarm-card"
        aria-label={[bot.name, roleName, area, word].filter(Boolean).join(", ")}
        onClick={onOpen}
        onContextMenu={(event) => openMenu(bot, event)}
        onPointerEnter={() => onPoint(true)}
        onPointerLeave={() => onPoint(false)}
        onFocus={(event) => {
          onPoint(true);
          if (event.currentTarget.matches(":focus-visible")) onReveal();
        }}
        onBlur={() => onPoint(false)}
        style={{ "--swarm-order": order } as CSSProperties}
        className={cn(
          "group pointer-events-auto relative flex size-full cursor-pointer items-center text-start outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset in-[.dragging]:cursor-grabbing",
          card,
          dropLook(drop),
        )}
      >
        {draggable ? (
          <GripVerticalIcon
            aria-hidden
            className="absolute start-0 top-1/2 size-3 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100 motion-reduce:transition-none"
          />
        ) : null}
        <BotAvatar hue={bot.avatarHue} activity={activity} className={face} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-sm leading-5 font-medium text-foreground">
              {bot.name}
            </span>
            <BotRoleTag role={bot.role} name={bot.name} />
            {status === "idle" ? null : (
              <SharedTooltipTrigger
                render={<span className="ms-auto flex shrink-0" />}
                label={word}
              >
                <BotStatusMark status={status} />
              </SharedTooltipTrigger>
            )}
          </span>
          {area === null ? null : (
            <span className="truncate text-xs leading-4 text-muted-foreground">{area}</span>
          )}
          <BotModelName selection={bot.modelSelection} environmentId={environmentId} />
        </span>
      </button>
      {dropLabel === null ? null : (
        <NodeToolbar
          isVisible
          position={Position.Top}
          className="pointer-events-none rounded-md bg-primary px-2 py-1 text-xs font-medium text-primary-foreground shadow-md"
        >
          {dropLabel}
        </NodeToolbar>
      )}
      <Ports used={ports} />
    </>
  );
}

/** The master's place while nobody has it. */
function SeatCard({ data: { drop, onAdd, onMenu, ports } }: NodeProps<SeatNode>) {
  return (
    <>
      <button
        type="button"
        onClick={onAdd}
        onContextMenu={onMenu}
        className={cn(
          "pointer-events-auto flex size-full cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-foreground/25 px-3.5 text-start outline-hidden hover:border-foreground/45 hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          dropLook(drop),
        )}
      >
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full border border-dashed border-foreground/25 text-muted-foreground">
          <PlusIcon aria-hidden className="size-4.5" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm leading-5 font-medium text-foreground">
            <T>Add a master</T>
          </span>
          <span className="line-clamp-2 text-xs leading-4 text-foreground/80">
            <T>Leads all your projects, so you only talk to one bot.</T>
          </span>
        </span>
      </button>
      <Ports used={ports} />
    </>
  );
}

/** Where the card that is dragged comes from. */
const Gap = () => (
  <span className="block size-full rounded-xl border border-dashed border-foreground/25" />
);

function OwnerCard({ data: { drop, ports } }: NodeProps<OwnerNode>) {
  const gt = useGT();
  return (
    <>
      <span
        data-slot="swarm-card"
        className={cn(
          "flex size-full items-center justify-center gap-1.5 rounded-full ps-1.5 pe-3",
          dropLook(drop),
        )}
      >
        <OwnerFace className="size-5" />
        <span className="min-w-0 truncate text-xs font-medium text-foreground">
          {gt({ context: "the person reading, as one party of a conversation" })`You`}
        </span>
      </span>
      <Ports used={ports} />
    </>
  );
}

const Line = ({ data }: EdgeProps<LineEdge>) => <StageLine {...data!} />;

const nodeTypes = { bot: BotCard, seat: SeatCard, owner: OwnerCard, gap: Gap, ...lightTypes };
const edgeTypes = { line: Line };

/** A card and everyone above it. */
function chainOf(lines: ReadonlyArray<ChartLine>, id: string | null): ReadonlySet<string> {
  const chain = new Set<string>();
  let at = id;
  while (at !== null) {
    chain.add(at);
    const above: string | undefined = lines.find((line) => line.to === at)?.from;
    at = above ?? null;
  }
  return chain;
}

interface ChartProps {
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Bot>;
  readonly tasks: ReadonlyArray<BotTask>;
  readonly suggestions: ReadonlyArray<BotSuggestion>;
  /** Undefined where this client may not add bots. */
  readonly onAddChief: (() => void) | undefined;
}

/** Who leads whom: the owner, the master, a captain for each project, and the bots below them. */
export function BotChart(props: ChartProps) {
  const { canMove } = useMoveBot(props.environmentId);
  // With a finger, a drag moves the picture. The menu is there as well.
  const canDrag = !useMediaQuery({ pointer: "coarse" }) && canMove;
  return (
    <>
      <WorkspacePageHeader electron={isElectron}>
        <h1 className="shrink-0 text-sm font-medium text-foreground">
          <T context="who leads whom among the bots">Org chart</T>
        </h1>
        {canDrag ? (
          <p className="min-w-0 truncate text-xs text-muted-foreground max-sm:hidden">
            <T>Drag a card onto another one to move a bot, or right-click it.</T>
          </p>
        ) : null}
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1">
        <StageFrame render={(size) => <Canvas {...props} {...size} canDrag={canDrag} />} />
      </div>
    </>
  );
}

/** A card in the hand: where on the stage it is, and where the pointer holds it. */
interface Drag {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly grip: { readonly x: number; readonly y: number };
}

const pointerOf = (event: Parameters<OnNodeDrag>[0]) => {
  const { clientX: x, clientY: y } = "touches" in event ? event.touches[0]! : event;
  return { x, y };
};

function Canvas({
  environmentId,
  bots,
  tasks,
  suggestions,
  onAddChief,
  canDrag,
  width,
  height,
}: ChartProps & {
  readonly canDrag: boolean;
  readonly width: number;
  readonly height: number;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const projectName = useBotProjectName(environmentId);
  const activities = useBotActivities({ environmentId, bots, tasks, suggestions });
  const canAddChief = useCanAddChief(environmentId, bots) && onAddChief !== undefined;
  const [pointed, setPointed] = useState<string | null>(null);
  const { canMove, move } = useMoveBot(environmentId);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** The same at once, for what happens before the picture has caught up. */
  const liveDrag = useRef<Drag | null>(null);
  const showDrag = (next: Drag | null) => {
    liveDrag.current = next;
    setDrag(next);
  };

  const team = bots.filter((bot) => bot.archivedAt === null);
  const chief = team.find((bot) => bot.role === "chief");
  const teams = botTeams(team);
  const layout = botChartLayout({
    chief: chief?.id ?? (canAddChief ? CHART_CHIEF : null),
    teams: teams.map(({ lead, reports }) => ({
      id: lead.id,
      reports: reports.map((bot) => bot.id),
    })),
    width,
    height,
  });
  const { controls, flow, reveal } = useStageView({ ...layout, width, height });

  const byCard = new Map<string, Bot>(team.map((bot) => [bot.id, bot]));
  const { x: left, y: top, zoom } = flow.viewport;
  /** What the card in the hand lies on. It stays with the pointer when the picture moves. */
  const holding = ({ id, x, y }: Drag) => {
    const bot = byCard.get(id);
    const card = layout.cards.get(id);
    if (bot === undefined || card === undefined) return undefined;
    const box = { ...card, x: (x - left) / zoom, y: (y - top) / zoom };
    const drops = new Map(
      [...layout.cards.keys()].flatMap((other) => {
        const onto = byCard.get(other) ?? (other === CHART_CHIEF ? null : undefined);
        const drop = onto === undefined ? undefined : dropOf(team, bot, onto);
        return drop === undefined ? [] : [[other, drop] as const];
      }),
    );
    const over = cardUnder(
      [...layout.cards].filter(([other]) => drops.has(other)),
      box,
    );
    return { bot, box, drops, drop: over === null ? undefined : drops.get(over) };
  };
  const endDrag = async () => {
    const last = liveDrag.current;
    const held = last === null ? undefined : holding(last);
    // It waits where it was dropped, so that it goes straight to its new place.
    if (held?.drop !== undefined) await move(held.bot, held.drop.moves);
    if (liveDrag.current === last) showDrag(null);
  };
  const held = drag === null ? undefined : holding(drag);
  const { drop, drops } = held ?? {};
  const partner = drop === undefined ? null : (drop.partner?.id ?? CHART_CHIEF);
  const dropLabel =
    drop === undefined
      ? null
      : drop.partner === null
        ? gt`Make it the master`
        : drop.joins
          ? gt`Work under ${{ name: drop.partner.name }}`
          : gt`Trade places with ${{ name: drop.partner.name }}`;
  const draggedId = held?.bot.id;

  const leads = new Set<string>(teams.map(({ lead }) => lead.id));
  const nodes = [...layout.cards].flatMap(
    ([id, box], order): ReadonlyArray<BotNode | SeatNode | OwnerNode> => {
      const place = { id, ...placed(box), zIndex: 3 };
      const ports = new Set(layout.lines.flatMap((line) => (line.to === id ? line.side : [])));
      const toDragged: Drop =
        partner === id
          ? "here"
          : drops === undefined || drops.has(id) || draggedId === id
            ? null
            : "closed";
      if (id === CHART_OWNER)
        return [{ ...place, type: "owner", data: { ports, drop: toDragged } }];
      const bot = byCard.get(id);
      if (bot === undefined)
        return onAddChief === undefined
          ? []
          : [
              {
                ...place,
                type: "seat",
                data: {
                  ports,
                  drop: toDragged,
                  onAdd: onAddChief,
                  onMenu: (event) =>
                    openContextMenu(event, [
                      { label: gt`Add a master`, icon: "user-plus", run: onAddChief },
                      ...(canMove && team.length > 0
                        ? [
                            {
                              label: gt`Choose one of your bots`,
                              children: team.map((one) => ({
                                label: one.name,
                                run: () => void move(one, [{ id: one.id, role: "chief" }]),
                              })),
                            },
                          ]
                        : []),
                    ]),
                },
              },
            ];
      return [
        {
          ...place,
          type: "bot",
          draggable: canDrag,
          data: {
            drop: toDragged,
            dropLabel: draggedId === id ? dropLabel : null,
            bot,
            activity: activities.get(bot.id),
            area:
              bot.role === "chief"
                ? gt`All projects`
                : leads.has(id)
                  ? projectName(bot.projectId)
                  : null,
            order,
            environmentId,
            ports,
            onOpen: () =>
              void navigate({ to: "/bots", search: { environment: environmentId, bot: bot.id } }),
            onPoint: (on) => setPointed(on ? id : null),
            onReveal: () => reveal(id),
          },
        },
      ];
    },
  );
  const lit = chainOf(layout.lines, pointed);
  const pointedBot = pointed === null ? undefined : byCard.get(pointed);
  const edges = layout.lines.map((line): LineEdge => {
    const shines = pointedBot !== undefined && (lit.has(line.to) || line.from === pointed);
    return {
      id: `${line.from}>${line.to}|${line.path}`,
      type: "line",
      source: line.from,
      target: line.to,
      sourceHandle: "bottom",
      targetHandle: line.side,
      zIndex: shines ? 2 : 1,
      domAttributes: hidden,
      data: {
        path: line.path,
        light: shines
          ? "lit"
          : byCard.has(line.to) && (byCard.has(line.from) || !canAddChief)
            ? "plain"
            : "faint",
        tone: shines ? botToneStyle(pointedBot.avatarHue) : undefined,
      },
    };
  });
  const seat = layout.cards.get(chief?.id ?? CHART_CHIEF);
  const light: ReadonlyArray<LightNode> =
    seat === undefined ? [] : [lightAround(seat), ringsAround(seat)];
  const glows = team.flatMap((bot) => {
    const card = layout.cards.get(bot.id);
    if (card === undefined || bot.id === draggedId) return [];
    return [
      glowBehind(bot.id, card, {
        tone: botToneStyle(bot.avatarHue),
        works: classifyBotStatus(activities.get(bot.id)) === "working",
        lit: bot.id === pointed,
      }),
    ];
  });
  const home = draggedId === undefined ? undefined : layout.cards.get(draggedId);
  const gap: ReadonlyArray<GapNode> =
    home === undefined ? [] : [{ id: "gap", type: "gap", ...placed(home), zIndex: 2, data: {} }];

  return (
    <ReactFlow
      ref={enableMotionAfterPaint}
      {...flow}
      aria-label={gt({ context: "who leads whom among the bots" })`Org chart`}
      nodes={[
        ...light,
        ...glows,
        ...gap,
        ...nodes.map((node) =>
          held !== undefined && node.id === draggedId
            ? { ...node, position: { x: held.box.x, y: held.box.y }, zIndex: 10 }
            : node,
        ),
      ]}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      panOnScroll
      // A hand that trembles still opens the bot.
      nodeDragThreshold={4}
      autoPanOnNodeDrag={!controls.fits}
      onNodeDragStart={(event, { id, position }) => {
        const pointer = pointerOf(event);
        const x = position.x * zoom + left;
        const y = position.y * zoom + top;
        showDrag({ id, x, y, grip: { x: pointer.x - x, y: pointer.y - y } });
      }}
      onNodeDrag={(event) => {
        const last = liveDrag.current;
        if (last === null) return;
        const pointer = pointerOf(event);
        showDrag({ ...last, x: pointer.x - last.grip.x, y: pointer.y - last.grip.y });
      }}
      onNodeDragStop={() => void endDrag()}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || liveDrag.current === null) return;
        event.stopPropagation();
        showDrag(null);
      }}
    >
      <StageBackdrop />
      <StageControls {...controls} />
    </ReactFlow>
  );
}
