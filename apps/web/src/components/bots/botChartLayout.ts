import { chunks, showing, steps, total, type Box, type Shown } from "../swarm/swarmLayout";

/** Someone right below the master, and the bots they lead. */
export interface ChartTeam {
  readonly id: string;
  readonly reports: ReadonlyArray<string>;
}

export interface ChartLine {
  readonly from: string;
  readonly to: string;
  readonly path: string;
  /** Where it reaches the card. */
  readonly side: "top" | "left";
}

export interface BotChartLayout extends Shown {
  readonly cards: ReadonlyMap<string, Box>;
  readonly lines: ReadonlyArray<ChartLine>;
}

export const CHART_OWNER = "owner";
/** The place of whoever leads all projects, while nobody does. */
export const CHART_CHIEF = "chief";

const OWNER = { width: 96, height: 32 };
const CHIEF = { width: 252, height: 80 };
const LEAD = { width: 236, height: 76 };
const BOT = { width: 208, height: 56 };
/** Lines run down here, beside the cards they lead to. */
const LANE = 28;
const OWNER_GAP = 24;
const CHIEF_GAP = 56;
const TEAM_GAP = 32;
const ROW_GAP = 36;
const LEAD_GAP = 20;
const BOT_GAP = 8;
const MARGIN = { side: 24, top: 20, bottom: 24 };
/** A second row, or bots side by side below a captain, has to make the picture so much larger. */
const WORTH_OF_ROW = 0.86;
const WORTH_OF_COLUMN = 0.94;
const MOST_COLUMNS = 3;
const SMALLEST = 0.64;

/**
 * Where everyone stands in the org chart. Adapted from Paperclip's org chart layout (MIT): cards of
 * one size for each level are packed in every way worth a look, the largest picture wins, and lines
 * run in lanes between the columns so that none crosses a card.
 */
export function botChartLayout({
  chief,
  height,
  teams,
  width,
}: {
  /** The card in the master's place. Null where there is no such place. */
  readonly chief: string | null;
  readonly teams: ReadonlyArray<ChartTeam>;
  readonly width: number;
  readonly height: number;
}): BotChartLayout {
  const top = OWNER.height + (chief === null ? 0 : OWNER_GAP + CHIEF.height);
  const arrange = (perRow: number, columns: number) => {
    const rows = chunks(
      teams.map((team) => {
        const across = Math.max(1, Math.min(columns, team.reports.length));
        const down = Math.ceil(team.reports.length / across);
        return {
          ...team,
          across,
          width: across * (LANE + BOT.width),
          height:
            LEAD.height + (down === 0 ? 0 : LEAD_GAP + down * BOT.height + (down - 1) * BOT_GAP),
        };
      }),
      perRow,
    );
    // One row hangs from above. In several, each captain is reached from the lane beside the column.
    const lane = rows.length > 1 ? LANE : 0;
    const widths = (rows[0] ?? []).map(
      (_, column) => lane + Math.max(...rows.flatMap((row) => row[column]?.width ?? [])),
    );
    const heights = rows.map((row) => Math.max(...row.map((team) => team.height)));
    const size = {
      width: Math.max(chief === null ? OWNER.width : CHIEF.width, total(widths, TEAM_GAP)),
      height: top + (rows.length === 0 ? 0 : CHIEF_GAP + total(heights, ROW_GAP)),
    };
    const shown = showing(size, { width, height }, MARGIN, SMALLEST);
    const worth =
      shown.worth * WORTH_OF_ROW ** (rows.length - 1) * WORTH_OF_COLUMN ** (columns - 1);
    return { rows, lane, widths, heights, size, shown, worth };
  };
  const { heights, lane, rows, shown, size, widths } = Array.from(
    { length: MOST_COLUMNS },
    (_, more) =>
      teams.length === 0
        ? [arrange(1, 1)]
        : teams.map((_, rows) => arrange(Math.ceil(teams.length / (rows + 1)), more + 1)),
  )
    .flat()
    .reduce((best, one) => (one.worth > best.worth ? one : best));

  const middle = size.width / 2;
  const cards = new Map<string, Box>([
    [CHART_OWNER, { ...OWNER, x: middle - OWNER.width / 2, y: 0 }],
  ]);
  const lines: Array<ChartLine> = [];
  if (chief !== null) {
    const y = OWNER.height + OWNER_GAP;
    cards.set(chief, { ...CHIEF, x: middle - CHIEF.width / 2, y });
    const path = steps([
      { x: middle, y: OWNER.height },
      { x: middle, y },
    ]).path;
    lines.push({ from: CHART_OWNER, to: chief, path, side: "top" });
  }
  const root = chief ?? CHART_OWNER;
  const trunk = [
    { x: middle, y: top },
    { x: middle, y: top + CHIEF_GAP / 2 },
  ];
  let y = top + CHIEF_GAP;
  rows.forEach((row, index) => {
    let x = middle - total(widths, TEAM_GAP) / 2;
    row.forEach((team, column) => {
      const left = x + lane;
      const center = left + team.width / 2;
      const lead: Box = { ...LEAD, x: center - LEAD.width / 2, y };
      cards.set(team.id, lead);
      const turn = lane === 0 ? center : x + LANE / 2;
      lines.push({
        from: root,
        to: team.id,
        side: lane === 0 ? "top" : "left",
        path: steps([
          ...trunk,
          { x: turn, y: top + CHIEF_GAP / 2 },
          ...(lane === 0
            ? [{ x: turn, y }]
            : [
                { x: turn, y: y + LEAD.height / 2 },
                { x: lead.x, y: y + LEAD.height / 2 },
              ]),
        ]).path,
      });
      const below = y + LEAD.height;
      team.reports.forEach((id, place) => {
        const side = left + (place % team.across) * (LANE + BOT.width);
        const bot: Box = {
          ...BOT,
          x: side + LANE,
          y: below + LEAD_GAP + Math.floor(place / team.across) * (BOT.height + BOT_GAP),
        };
        cards.set(id, bot);
        lines.push({
          from: team.id,
          to: id,
          side: "left",
          path: steps([
            ...(team.across === 1
              ? [{ x: side + LANE / 2, y: below }]
              : [
                  { x: center, y: below },
                  { x: center, y: below + LEAD_GAP / 2 },
                  { x: side + LANE / 2, y: below + LEAD_GAP / 2 },
                ]),
            { x: side + LANE / 2, y: bot.y + BOT.height / 2 },
            { x: bot.x, y: bot.y + BOT.height / 2 },
          ]).path,
        });
      });
      x += widths[column]! + TEAM_GAP;
    });
    y += heights[index]! + ROW_GAP;
  });
  return { cards, lines, view: shown.view, whole: shown.whole };
}
