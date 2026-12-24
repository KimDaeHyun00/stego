import type { Bot, BotSuggestion, BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  Background,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { T, useGT } from "gt-react";
import { PlusIcon } from "lucide-react";
import { useState, type CSSProperties } from "react";

import { useBotMenu } from "./useBotMenu";
import { isElectron } from "~/env";
import { cn } from "~/lib/utils";
import { useCanAddChief, type BotActivity } from "~/state/bots";
import { OwnerFace } from "../swarm/LiveSwarmPeople";
import {
  hidden,
  Light,
  lightAround,
  placed,
  Ports,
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
import { classifyBotStatus } from "./BotStatus.logic";
import { botTeams } from "./botTree";
import { useBotActivities } from "./useBotActivities";
import { useBotProjectName } from "./useBotProjectName";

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
    readonly onOpen: () => void;
    readonly onPoint: (pointed: boolean) => void;
    readonly onReveal: () => void;
  },
  "bot"
>;
type SeatNode = Node<{ readonly ports: ReadonlySet<string>; readonly onAdd: () => void }, "seat">;
type OwnerNode = Node<{ readonly ports: ReadonlySet<string> }, "owner">;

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

function BotCard({
  data: { activity, area, bot, environmentId, onOpen, onPoint, onReveal, order, ports },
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
          "pointer-events-auto relative flex size-full cursor-pointer items-center text-start outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
          card,
        )}
      >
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
      <Ports used={ports} />
    </>
  );
}

/** The master's place while nobody has it. */
function SeatCard({ data: { onAdd, ports } }: NodeProps<SeatNode>) {
  return (
    <>
      <button
        type="button"
        onClick={onAdd}
        className="pointer-events-auto flex size-full cursor-pointer items-center gap-3 rounded-2xl border border-dashed border-foreground/25 px-3.5 text-start outline-hidden transition-colors duration-150 hover:border-foreground/45 hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none"
      >
        <span className="flex size-12 shrink-0 items-center justify-center rounded-full border border-dashed border-foreground/25 text-muted-foreground">
          <PlusIcon aria-hidden className="size-4.5" />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm leading-5 font-medium text-foreground">
            <T>Add a master</T>
          </span>
          <span className="line-clamp-2 text-xs leading-4 text-muted-foreground">
            <T>Leads all your projects, so you only talk to one bot.</T>
          </span>
        </span>
      </button>
      <Ports used={ports} />
    </>
  );
}

function OwnerCard({ data: { ports } }: NodeProps<OwnerNode>) {
  const gt = useGT();
  return (
    <>
      <span
        data-slot="swarm-card"
        className="flex size-full items-center justify-center gap-1.5 rounded-full ps-1.5 pe-3"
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

const nodeTypes = { bot: BotCard, seat: SeatCard, owner: OwnerCard, light: Light };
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
  return (
    <>
      <WorkspacePageHeader electron={isElectron}>
        <h1 className="truncate text-sm font-medium text-foreground">
          <T context="who leads whom among the bots">Org chart</T>
        </h1>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1">
        <StageFrame render={(size) => <Canvas {...props} {...size} />} />
      </div>
    </>
  );
}

function Canvas({
  environmentId,
  bots,
  tasks,
  suggestions,
  onAddChief,
  width,
  height,
}: ChartProps & { readonly width: number; readonly height: number }) {
  const gt = useGT();
  const navigate = useNavigate();
  const projectName = useBotProjectName(environmentId);
  const activities = useBotActivities({ environmentId, bots, tasks, suggestions });
  const canAddChief = useCanAddChief(environmentId, bots) && onAddChief !== undefined;
  const [pointed, setPointed] = useState<string | null>(null);

  const team = bots.filter((bot) => bot.archivedAt === null);
  const chief = team.find((bot) => bot.role === "chief");
  const teams = botTeams(team);
  const layout = botChartLayout({
    chief: chief !== undefined || canAddChief,
    teams: teams.map(({ lead, reports }) => ({
      id: lead.id,
      reports: reports.map((bot) => bot.id),
    })),
    width,
    height,
  });
  const { controls, flow, reveal } = useStageView({ ...layout, width, height });

  const byCard = new Map<string, Bot>(team.map((bot) => [bot.id, bot]));
  if (chief !== undefined) byCard.set(CHART_CHIEF, chief);
  const leads = new Set<string>(teams.map(({ lead }) => lead.id));
  const nodes = [...layout.cards].flatMap(
    ([id, box], order): ReadonlyArray<BotNode | SeatNode | OwnerNode> => {
      const place = { id, ...placed(box), zIndex: 3 };
      const ports = new Set(layout.lines.flatMap((line) => (line.to === id ? line.side : [])));
      if (id === CHART_OWNER) return [{ ...place, type: "owner", data: { ports } }];
      const bot = byCard.get(id);
      if (bot === undefined)
        return onAddChief === undefined
          ? []
          : [{ ...place, type: "seat", data: { ports, onAdd: onAddChief } }];
      return [
        {
          ...place,
          type: "bot",
          data: {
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
  const seat = layout.cards.get(CHART_CHIEF);
  const light: ReadonlyArray<LightNode> = seat === undefined ? [] : [lightAround(seat)];

  return (
    <ReactFlow
      ref={enableMotionAfterPaint}
      {...flow}
      aria-label={gt({ context: "who leads whom among the bots" })`Org chart`}
      nodes={[...light, ...nodes]}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      panOnScroll
    >
      <Background gap={22} size={1.5} />
      <StageControls {...controls} />
    </ReactFlow>
  );
}
