import {
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  type LiveSwarmGroup,
  type LiveSwarmMember,
} from "@stego-dev/contracts";

import { flowLinePath } from "../FlowLine";

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface Point {
  readonly x: number;
  readonly y: number;
}

export type Side = "top" | "right" | "bottom" | "left";

/** A work group: its people's cards stand in it, under its name. */
export interface Frame extends Box {
  readonly group: LiveSwarmGroup;
  readonly count: number;
}

/** How words get from one card to another. */
export interface Way {
  readonly path: string;
  /** About how long it is. */
  readonly length: number;
  /** Where on it something can be written. */
  readonly middle: Point;
  /** Which side of each card it leaves and reaches. */
  readonly sides: readonly [from: Side, to: Side];
}

/** Everyone who hangs on one branch below the master: a group, or someone without one. */
export interface Branch {
  readonly group: LiveSwarmGroup | null;
  readonly handles: ReadonlyArray<string>;
  readonly way: Way;
}

interface View extends Point {
  readonly zoom: number;
}

/** How a picture is shown in its pane. */
export interface Shown {
  /** Shows it in the middle of the pane, and its top when not all of it has room. */
  readonly view: View;
  /** Shows all of it, however small. */
  readonly whole: View;
}

export interface SwarmLayout extends Shown {
  /** The cards have room for what everyone does, not only for the names. */
  readonly roomy: boolean;
  /** Where everyone stands, the owner and the master too. */
  readonly cards: ReadonlyMap<string, Box>;
  readonly frames: ReadonlyArray<Frame>;
  readonly branches: ReadonlyArray<Branch>;
  /** Null when one of the two is not there. */
  readonly way: (from: string, to: string) => Way | null;
  /** To everyone else at once, along the branches. */
  readonly waysToAll: (from: string) => ReadonlyArray<Way>;
}

/** A crowd gets smaller cards before it gets a smaller picture. */
const CARDS = [
  { roomy: true, width: 208, height: 56, worth: 1, smallest: 0.64 },
  { roomy: false, width: 158, height: 40, worth: 0.87, smallest: 0.75 },
] as const;
/** A second row, or people side by side in a group, has to make the picture so much larger. */
const WORTH_OF_ROW = 0.86;
const WORTH_OF_COLUMN = 0.94;
const LEAD = { width: 228, height: 68 };
const OWNER = { width: 96, height: 32 };
const FRAME = { top: 34, side: 10 };
const CARD_GAP = 8;
/** Lines run between two columns of cards, and more of them between two groups. */
const COLUMN_GAP = 36;
const BRANCH_GAP = 48;
const ROW_GAP = 74;
const OWNER_GAP = 24;
const LEAD_GAP = 62;
/** How far above a row the branches spread, and how far below it lines pass under it. */
const SPREAD = 32;
const UNDERPASS = 20;
/** Lines run down close to the group they come from, so the ones of two groups lie side by side. */
const TRACK = 14;
const MOST_COLUMNS = 3;
/** The words that are being said stand under the picture. */
const MARGIN = { side: 20, top: 16, bottom: 84 };

export const chunks = <Item>(items: ReadonlyArray<Item>, size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

export const total = (sizes: ReadonlyArray<number>, gap: number) =>
  sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, sizes.length - 1);

/** Without the points it only passes on a straight line, which would each be drawn as a bend. */
const bends = (points: ReadonlyArray<Point>) =>
  points.reduce<Array<Point>>((kept, point) => {
    const [before, last] = [kept.at(-2), kept.at(-1)];
    if (last !== undefined && last.x === point.x && last.y === point.y) return kept;
    if (
      before !== undefined &&
      last !== undefined &&
      ((before.x === last.x && last.x === point.x) || (before.y === last.y && last.y === point.y))
    )
      kept.pop();
    kept.push(point);
    return kept;
  }, []);

const distance = (one: Point, other: Point) => Math.hypot(one.x - other.x, one.y - other.y);

/** Level and upright lines with round corners. */
export function steps(points: ReadonlyArray<Point>): Pick<Way, "path" | "length"> {
  const corners = bends(points);
  const path = corners.map((corner, index) => {
    const [before, after] = [corners[index - 1], corners[index + 1]];
    if (before === undefined) return `M${corner.x} ${corner.y}`;
    if (after === undefined) return `L${corner.x} ${corner.y}`;
    const radius = Math.min(12, distance(before, corner) / 2, distance(corner, after) / 2);
    const toward = (point: Point) =>
      `${corner.x + Math.sign(point.x - corner.x) * radius} ${corner.y + Math.sign(point.y - corner.y) * radius}`;
    return `L${toward(before)}Q${corner.x} ${corner.y} ${toward(after)}`;
  });
  return {
    path: path.join(""),
    length: corners.reduce(
      (sum, corner, index) => sum + (index === 0 ? 0 : distance(corners[index - 1]!, corner)),
      0,
    ),
  };
}

/**
 * How large a picture can be shown, and what that is worth. Names can be read down to `smallest`: a
 * picture that would have to be smaller goes on below the pane instead.
 */
export function showing(
  size: { readonly width: number; readonly height: number },
  pane: { readonly width: number; readonly height: number },
  margin: { readonly side: number; readonly top: number; readonly bottom: number },
  smallest: number,
): Shown & { readonly worth: number } {
  const room = pane.height - margin.top - margin.bottom;
  const across = Math.min(1, (pane.width - 2 * margin.side) / size.width);
  const fits = Math.min(across, room / size.height);
  const zoom = Math.max(fits, Math.min(smallest, across));
  const at = (zoom: number): View => ({
    x: Math.round((pane.width - size.width * zoom) / 2),
    y: Math.round(margin.top + Math.max(0, (room - size.height * zoom) / 2)),
    zoom,
  });
  return {
    worth: zoom * Math.min(1, zoom / smallest) * Math.sqrt(fits / zoom),
    view: at(zoom),
    whole: at(fits),
  };
}

/**
 * The team as a tree: the owner, the master below, and under it a branch for each group. It takes
 * whatever arrangement fills the pane best. Branches run straight, and who talks to each other is
 * joined by a curve that passes between the cards. Nobody moves while the swarm is played back.
 */
export function swarmLayout({
  groups,
  height,
  members,
  width,
}: {
  readonly members: ReadonlyArray<Pick<LiveSwarmMember, "handle" | "groupId">>;
  readonly groups: ReadonlyArray<LiveSwarmGroup>;
  readonly width: number;
  readonly height: number;
}): SwarmLayout {
  const known = new Set(groups.map((group) => group.id));
  const people = members.filter((member) => member.handle !== LIVE_SWARM_LEAD);
  const teams = [
    ...groups.map((group) => ({
      group,
      handles: people.flatMap((one) => (one.groupId === group.id ? [one.handle] : [])),
    })),
    ...people
      .filter((one) => one.groupId === null || !known.has(one.groupId))
      .map((one) => ({ group: null, handles: [one.handle] })),
  ].filter((team) => team.handles.length > 0);

  const arrange = (card: (typeof CARDS)[number], columns: number, perRow: number) => {
    const rows = chunks(
      teams.map((team) => {
        const across = Math.min(columns, team.handles.length);
        const down = Math.ceil(team.handles.length / across);
        const inset = team.group === null ? { top: 0, side: 0 } : FRAME;
        return {
          ...team,
          across,
          inset,
          width: across * card.width + (across - 1) * COLUMN_GAP + 2 * inset.side,
          height: inset.top + down * card.height + (down - 1) * CARD_GAP + inset.side,
        };
      }),
      perRow,
    );
    const widths = rows.map((row) =>
      total(
        row.map((team) => team.width),
        BRANCH_GAP,
      ),
    );
    const heights = rows.map((row) => Math.max(...row.map((team) => team.height)));
    const size = {
      width: Math.max(LEAD.width, ...widths),
      height:
        OWNER.height +
        OWNER_GAP +
        LEAD.height +
        (rows.length === 0 ? 0 : LEAD_GAP + total(heights, ROW_GAP) + UNDERPASS),
    };
    const shown = showing(size, { width, height }, MARGIN, card.smallest);
    const worth =
      shown.worth *
      card.worth *
      WORTH_OF_ROW ** (rows.length - 1) *
      WORTH_OF_COLUMN ** (columns - 1);
    return { card, rows, widths, heights, size, shown, worth };
  };
  const all = CARDS.flatMap((card) =>
    Array.from({ length: MOST_COLUMNS }, (_, more) =>
      teams.length === 0
        ? [arrange(card, 1, 1)]
        : teams.map((_, rows) => arrange(card, more + 1, Math.ceil(teams.length / (rows + 1)))),
    ).flat(),
  );
  const { card, heights, rows, shown, size, widths } = all.reduce((best, one) =>
    one.worth > best.worth ? one : best,
  );

  const middle = Math.round(size.width / 2);
  const owner: Box = { ...OWNER, x: middle - OWNER.width / 2, y: 0 };
  const lead: Box = { ...LEAD, x: middle - LEAD.width / 2, y: OWNER.height + OWNER_GAP };
  const cards = new Map<string, Box>([
    [LIVE_SWARM_OWNER, owner],
    [LIVE_SWARM_LEAD, lead],
  ]);
  const frames: Array<Frame> = [];
  /** Which column of which row someone stands in, and where lines run down beside it. */
  const places = new Map<
    string,
    { readonly row: number; readonly column: number; readonly left: number; readonly right: number }
  >();
  /** From the master to each of them. */
  const stems = new Map<string, ReadonlyArray<Point>>();
  const branches: Array<Omit<Branch, "way"> & { readonly stem: ReadonlyArray<Point> }> = [];
  const below: Array<number> = [];
  let top = lead.y + lead.height + LEAD_GAP;
  let trunk: ReadonlyArray<Point> = [{ x: middle, y: lead.y + lead.height }];
  rows.forEach((row, index) => {
    const spread = top - SPREAD;
    const from = Math.round(middle - widths[index]! / 2);
    let columns = 0;
    let x = from;
    for (const team of row) {
      const center = x + team.width / 2;
      const stem = [
        ...trunk,
        { x: trunk.at(-1)!.x, y: spread },
        { x: center, y: spread },
        { x: center, y: top },
      ];
      team.handles.forEach((handle, place) => {
        const column = place % team.across;
        const box = {
          width: card.width,
          height: card.height,
          x: x + team.inset.side + column * (card.width + COLUMN_GAP),
          y: top + team.inset.top + Math.floor(place / team.across) * (card.height + CARD_GAP),
        };
        cards.set(handle, box);
        places.set(handle, {
          row: index,
          column: columns + column,
          left: column === 0 ? x - TRACK : box.x - COLUMN_GAP / 3,
          right:
            column === team.across - 1
              ? x + team.width + TRACK
              : box.x + box.width + COLUMN_GAP / 3,
        });
        stems.set(handle, stem);
      });
      columns += team.across;
      branches.push({ group: team.group, handles: team.handles, stem });
      if (team.group !== null) {
        const { group, height: tall, width: wide } = team;
        frames.push({ group, count: team.handles.length, x, y: top, width: wide, height: tall });
      }
      x += team.width + BRANCH_GAP;
    }
    // The rows below hang on the free space in this one that is closest to the middle.
    const gaps = row.slice(1).map((_, place) => {
      const before = row.slice(0, place + 1).map((team) => team.width);
      return from + total(before, BRANCH_GAP) + BRANCH_GAP / 2;
    });
    const gap = (gaps.length === 0 ? [from - BRANCH_GAP / 2] : gaps).reduce((best, one) =>
      Math.abs(one - middle) < Math.abs(best - middle) ? one : best,
    );
    trunk = [...trunk, { x: trunk.at(-1)!.x, y: spread }, { x: gap, y: spread }];
    top += heights[index]!;
    below.push(top + UNDERPASS);
    top += ROW_GAP;
  });

  /** Along the branches. The two of them may share the way down from the master. */
  const alongTree = (from: ReadonlyArray<Point>, to: ReadonlyArray<Point>): Way => {
    const together = from.findIndex(
      (point, index) => point.x !== to[index]?.x || point.y !== to[index]?.y,
    );
    const shared = together === -1 ? from.length : together;
    const points = [...from.slice(Math.max(0, shared - 1)).toReversed(), ...to.slice(shared)];
    const end = to.length > from.length ? to : from;
    return {
      ...steps(points),
      middle: { x: end.at(-1)!.x, y: end.at(-1)!.y - SPREAD / 2 },
      sides: [from.length > 1 ? "top" : "bottom", to.length > 1 ? "top" : "bottom"],
    };
  };
  const root = [{ x: middle, y: lead.y + lead.height }];
  const ownerStem = [{ x: middle, y: OWNER.height }];

  const way = (from: string, to: string): Way | null => {
    const [one, other] = [cards.get(from), cards.get(to)];
    if (one === undefined || other === undefined) return null;
    const [here, there] = [places.get(from), places.get(to)];
    if (here === undefined || there === undefined) {
      const reversed = to === LIVE_SWARM_OWNER || (to === LIVE_SWARM_LEAD && here !== undefined);
      const [upper, lower] = reversed ? [to, from] : [from, to];
      const start = upper === LIVE_SWARM_OWNER ? ownerStem : root;
      const stem = stems.get(lower) ?? [{ x: middle, y: lead.y }];
      const points = upper === LIVE_SWARM_OWNER ? [...start, ...stem] : stem;
      const { x, y } = stem.at(-1)!;
      return {
        ...steps(reversed ? points.toReversed() : points),
        middle: { x, y: y - (lower === LIVE_SWARM_LEAD ? OWNER_GAP : SPREAD) / 2 },
        sides: reversed ? ["top", "bottom"] : ["bottom", "top"],
      };
    }
    const [y1, y2] = [one.y + one.height / 2, other.y + other.height / 2];
    const edge = (box: Box, side: Side) => (side === "left" ? box.x : box.x + box.width);
    if (here.row === there.row && here.column === there.column) {
      // Out to the free side, and the farther the wider, so that such lines lie around each other.
      const side = one.x + one.width / 2 < middle ? "left" : "right";
      const x = edge(one, side);
      const bulge = Math.min(30, 14 + Math.abs(y2 - y1) * 0.12) * (side === "left" ? -1 : 1);
      return {
        path: `M${x} ${y1}C${x + bulge} ${y1} ${x + bulge} ${y2} ${x} ${y2}`,
        length: Math.abs(y2 - y1) + Math.abs(bulge),
        middle: { x: x + bulge * 0.75, y: (y1 + y2) / 2 },
        sides: [side, side],
      };
    }
    const rightward = other.x + other.width / 2 >= one.x + one.width / 2;
    const sides = rightward ? (["right", "left"] as const) : (["left", "right"] as const);
    const [x1, x2] = [edge(one, sides[0]), edge(other, sides[1])];
    if (here.row === there.row && Math.abs(here.column - there.column) === 1) {
      return {
        path: flowLinePath({ x1, y1, x2, y2 }),
        length: Math.hypot(x2 - x1, y2 - y1),
        middle: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
        sides,
      };
    }
    const [down, up] = [here[sides[0]], there[sides[1]]];
    const under = below[Math.min(here.row, there.row)]!;
    return {
      ...steps([
        { x: x1, y: y1 },
        { x: down, y: y1 },
        { x: down, y: under },
        { x: up, y: under },
        { x: up, y: y2 },
        { x: x2, y: y2 },
      ]),
      middle: { x: (down + up) / 2, y: under },
      sides,
    };
  };

  const waysToAll = (from: string): ReadonlyArray<Way> => {
    if (from === LIVE_SWARM_OWNER || from === LIVE_SWARM_LEAD)
      return branches.flatMap((branch) => way(from, branch.handles[0]!) ?? []);
    const stem = stems.get(from);
    if (stem === undefined) return [];
    return [
      alongTree(stem, root),
      ...branches
        .filter((branch) => !branch.handles.includes(from))
        .map((branch) => alongTree(stem, branch.stem)),
    ];
  };

  return {
    roomy: card.roomy,
    cards,
    frames,
    branches: branches.map(({ stem, ...branch }) => ({ ...branch, way: alongTree(root, stem) })),
    view: shown.view,
    whole: shown.whole,
    way,
    waysToAll,
  };
}
