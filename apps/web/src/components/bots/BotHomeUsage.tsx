import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { isAtomCommandInterrupted } from "@stego-dev/client-runtime/state/runtime";
import type { Bot, BotId, BotUsageBoardResult, EnvironmentId } from "@stego-dev/contracts";
import { formatDayShort, formatTokens, makeWindow } from "@stego-dev/shared/usageFormat";
import { msg, T, useGT, useLocale, useMessages } from "gt-react";
import { Fragment, useEffect, useEffectEvent, useState, type CSSProperties } from "react";

import { useNowMinute } from "~/hooks/useNowMinute";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatCompactElapsedSeconds, formatElapsedSeconds } from "../chat/AgentElapsed";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { BotAvatar } from "./BotAvatar";
import { botToneStyle } from "./BotMessage";
import {
  buildBotUsageChart,
  dayShares,
  rowFigures,
  usageAmount,
  usageAxis,
  usagePartial,
  type BotUsageChart,
  type BotUsageFigures,
  type BotUsageMetric,
} from "./botUsageChart";

const METRICS = [
  { value: "cost", label: msg("Cost") },
  { value: "tokens", label: msg("Tokens") },
  { value: "time", label: msg({ context: "how long the bots worked" })`Time` },
] as const;

const PERIODS = [
  { days: 7, label: msg("7 days") },
  { days: 14, label: msg("14 days") },
  { days: 30, label: msg("30 days") },
] as const;

const PLOT_HEIGHT = 120;
/** Of the smallest bar, and of the striped cap on what is not known. */
const LEAST_HEIGHT = 4;
const othersClassName = "bg-muted-foreground/45";

// A bare 45° gradient draws some stripes thinner; a tile of whole pixels does not.
const unknownStripes: CSSProperties = {
  backgroundImage: "repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 50%)",
  backgroundSize: "4px 4px",
};

/** Centred on its day, except where the plot's edge would cut it off. */
function overDay(index: number, count: number): CSSProperties {
  const at = ((index + 0.5) / count) * 100;
  return { left: `${at}%`, translate: `clamp(${-at}cqw, -50%, ${100 - at}cqw - 100%)` };
}

/** A value may stand on a gridline or on the bar next to it. */
const halo = Array(3).fill("0 0 2px var(--background)").join(", ");

/** The card's numbers and dates as text. */
function useUsageText() {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  // The page may stay open over midnight, and the last day is yesterday then.
  const today = makeWindow(1, new Date(`${useNowMinute()}:00.000Z`)).untilDay;
  // A plain "$" in every language: "US$" leaves no room for a value over each bar.
  const dollars: Intl.NumberFormatOptions = {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
  };
  const exact = new Intl.NumberFormat(locale, dollars);
  const brief = new Intl.NumberFormat(locale, {
    ...dollars,
    trailingZeroDisplay: "stripIfInteger",
  });
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const cost = (value: number, format: Intl.NumberFormat) =>
    value > 0 && value < 0.01 ? `<${format.format(0.01)}` : format.format(value);

  return {
    day: (day: string) => (day === today ? gt`Today` : formatDayShort(day, locale)),
    figure: (figures: BotUsageFigures, metric: BotUsageMetric) => {
      const value = usageAmount(figures, metric);
      const more = usagePartial(figures, metric) ? "+" : "";
      if (metric === "cost") {
        return value === 0 && more !== "" ? gt`Unpriced` : `${cost(value, exact)}${more}`;
      }
      if (metric === "time") return formatElapsedSeconds(value / 1000, m);
      return `${formatTokens(value, locale)}${more} ${gt`tokens`}`;
    },
    /** Short enough to stand beside the axis or over a bar. */
    short: (value: number, metric: BotUsageMetric) => {
      if (value === 0) return "0";
      if (metric === "cost") return cost(value < 100 ? value : Math.round(value), brief);
      if (metric === "tokens") return formatTokens(value, locale);
      return formatCompactElapsedSeconds(value / 1000, m, decimal);
    },
  };
}

/**
 * What the bots used, day by day and bot by bot. The server is asked once per visit; a longer period
 * only when somebody picks it.
 */
export function BotHomeUsage({
  environmentId,
  botsById,
  activeBotIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly activeBotIds: ReadonlySet<BotId>;
}) {
  const gt = useGT();
  const [board, setBoard] = useState<BotUsageBoardResult | null>(null);
  const [period, setPeriod] = useState(14);
  const readBoard = useAtomCommand(serverEnvironment.botUsageBoard, {
    label: "bots home usage board",
    reportFailure: false,
  });

  const read = (days?: 30) => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return readBoard({ environmentId, input: { timeZone, days } });
  };
  /** Shows an answer, or says that there is none. */
  const take = (result: Awaited<ReturnType<typeof read>>) => {
    if (result._tag === "Success") {
      setBoard(result.value);
      return true;
    }
    if (!isAtomCommandInterrupted(result as never)) {
      toastManager.add({ type: "error", title: gt`Could not read the bots' usage.` });
    }
    return false;
  };

  const openBoard = useEffectEvent(() => {
    let cancelled = false;
    void read().then((result) => {
      if (!cancelled) take(result);
    });
    return () => {
      cancelled = true;
    };
  });

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- the board is a point-in-time count read once per home visit; there is no live channel for it, so the read is a fetch, not a subscription
  useEffect(() => openBoard(), []);

  if (board === null || board.bots.length === 0) return null;

  const pickPeriod = async (days: number) => {
    setPeriod(days);
    if (days > board.days.length && !take(await read(30))) {
      setPeriod((current) => (current === days ? period : current));
    }
  };

  return (
    <UsageCard
      board={board}
      botsById={botsById}
      activeBotIds={activeBotIds}
      period={period}
      onPeriodChange={(days) => void pickPeriod(days)}
    />
  );
}

function UsageCard({
  board,
  botsById,
  activeBotIds,
  period,
  onPeriodChange,
}: {
  readonly board: BotUsageBoardResult;
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly activeBotIds: ReadonlySet<BotId>;
  readonly period: number;
  readonly onPeriodChange: (days: number) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [pickedMetric, setPickedMetric] = useState<BotUsageMetric | null>(null);
  const [pinnedDay, setPinnedDay] = useState<string | null>(null);
  const [pointedDay, setPointedDay] = useState<string | null>(null);
  const [pointedRow, setPointedRow] = useState<BotId | "others" | null>(null);
  const text = useUsageText();

  const metric = pickedMetric ?? (board.days.some((day) => day.costUsd > 0) ? "cost" : "tokens");
  const chart = buildBotUsageChart(board, activeBotIds, period, metric);
  const shownDay = chart.days.find((day) => day.day === (pointedDay ?? pinnedDay)) ?? null;
  const total = shownDay ?? chart.total;
  const lastDays = (days: number) => gt`Last ${{ days }} days`;
  const loading = period > board.days.length;

  return (
    <section
      aria-busy={loading}
      className="@container/usage flex flex-col gap-2 text-xs leading-5 text-muted-foreground"
    >
      <div className="flex flex-col gap-x-3 px-2 @md/usage:flex-row">
        <div className="flex min-w-0 gap-2">
          <h2 className="font-medium">
            <T>Usage</T>
          </h2>
          <span className={cn("truncate", shownDay !== null && "font-medium text-foreground")}>
            {shownDay === null ? lastDays(chart.days.length) : text.day(shownDay.day)}
          </span>
        </div>
        <p className="tabular-nums @md/usage:ms-auto">
          {METRICS.map((option, index) => (
            <Fragment key={option.value}>
              {index === 0 ? null : " · "}
              <span className={option.value === metric ? "font-medium text-foreground" : undefined}>
                {text.figure(total, option.value)}
              </span>
            </Fragment>
          ))}
        </p>
      </div>
      <div className="glass-panel rounded-xl px-4 py-2">
        <div className="flex flex-wrap justify-between gap-2 pt-1">
          <ToggleGroup
            aria-label={gt`Usage metric`}
            variant="segmented"
            value={[metric]}
            onValueChange={(next) => {
              const picked = METRICS.find((option) => option.value === next[0]);
              if (picked !== undefined) setPickedMetric(picked.value);
            }}
          >
            {METRICS.map((option) => (
              <Toggle key={option.value} value={option.value}>
                {m(option.label)}
              </Toggle>
            ))}
          </ToggleGroup>
          <ToggleGroup
            aria-label={gt`Usage period`}
            variant="segmented"
            value={[String(period)]}
            onValueChange={(next) => {
              setPinnedDay(null);
              if (next[0] !== undefined) onPeriodChange(Number(next[0]));
            }}
          >
            {/* A server that does not split its days by bot knows no longer period either. */}
            {PERIODS.filter((option) => chart.split || option.days <= board.days.length).map(
              (option) => (
                <Toggle key={option.days} value={String(option.days)}>
                  {m(option.label)}
                </Toggle>
              ),
            )}
          </ToggleGroup>
        </div>
        <div className={cn("transition-opacity", loading && "opacity-40 delay-150")}>
          <UsagePlot
            chart={chart}
            metric={metric}
            text={text}
            botsById={botsById}
            shownDay={shownDay?.day ?? null}
            pinnedDay={pinnedDay}
            pointedRow={chart.split ? pointedRow : null}
            onPointDay={setPointedDay}
            onPinDay={setPinnedDay}
          />
          {chart.split ? null : <p className="mt-3">{lastDays(board.days.length)}</p>}
          <ul className="mt-2 flex flex-col @md/usage:grid @md/usage:grid-cols-[auto_auto_minmax(0,1fr)_auto_auto_auto] @md/usage:gap-x-2.5">
            {chart.rows.map((row) => {
              const bot = row.botId === null ? undefined : botsById.get(row.botId);
              const figures = rowFigures(chart, row, shownDay?.day ?? null);
              return (
                <li
                  key={row.botId ?? "others"}
                  onPointerEnter={() => setPointedRow(row.botId ?? "others")}
                  onPointerLeave={() => setPointedRow(null)}
                  style={bot === undefined ? undefined : botToneStyle(bot.avatarHue)}
                  className="bot-tone flex flex-wrap items-center gap-x-2.5 py-1.5 @md/usage:col-span-full @md/usage:grid @md/usage:grid-cols-subgrid"
                >
                  <span
                    aria-hidden
                    className={cn(
                      "size-2 shrink-0 rounded-xs forced-color-adjust-none",
                      bot === undefined ? othersClassName : "bg-bot",
                    )}
                  />
                  <span className="size-4 shrink-0">
                    {bot === undefined ? null : (
                      <BotAvatar hue={bot.avatarHue} still className="size-full" />
                    )}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {bot?.name ?? gt`Other bots`}
                  </span>
                  <span className="order-last flex basis-full gap-x-2.5 ps-11 tabular-nums @md/usage:contents">
                    {METRICS.filter((option) => option.value !== metric).map((option) => (
                      <span key={option.value} className="@md/usage:min-w-20 @md/usage:text-end">
                        {text.figure(figures, option.value)}
                      </span>
                    ))}
                  </span>
                  <span
                    className={cn(
                      "min-w-18 text-end text-sm font-medium tabular-nums",
                      usageAmount(figures, metric) > 0 && "text-foreground",
                    )}
                  >
                    {text.figure(figures, metric)}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
        {board.days.some((day) => usagePartial(day, "cost")) ? (
          <p
            className={cn(
              "mt-1 mb-2 text-2xs leading-4",
              !usagePartial(
                chart.total,
                metric === "cost" || chart.total.costUsd > 0 ? "cost" : "tokens",
              ) && "invisible",
            )}
          >
            <T>
              Stripes and + mark work without a known price or token count. The real figure is
              higher.
            </T>
          </p>
        ) : null}
      </div>
    </section>
  );
}

/**
 * One stacked bar per day. Borrowed: few round values and labels only where they fit from Observable
 * Plot (ISC), 30% for the days beside the shown one from Tremor (Apache-2.0), a least height for the
 * whole bar instead of its parts from Recharts (MIT).
 */
function UsagePlot({
  chart,
  metric,
  text,
  botsById,
  shownDay,
  pinnedDay,
  pointedRow,
  onPointDay,
  onPinDay,
}: {
  readonly chart: BotUsageChart;
  readonly metric: BotUsageMetric;
  readonly text: ReturnType<typeof useUsageText>;
  readonly botsById: ReadonlyMap<BotId, Bot>;
  readonly shownDay: string | null;
  readonly pinnedDay: string | null;
  readonly pointedRow: BotId | "others" | null;
  readonly onPointDay: (day: string | null) => void;
  readonly onPinDay: (day: string | null) => void;
}) {
  const gt = useGT();
  const count = chart.days.length;
  const peak = Math.max(...chart.days.map((day) => usageAmount(day, metric)));
  // With nothing known on any day, none of them stands out.
  const highest =
    peak > 0 ? chart.days.findLast((day) => usageAmount(day, metric) === peak)?.day : undefined;
  const axis = usageAxis(peak, metric);
  const toPixels = (amount: number) =>
    axis.max === 0 ? 0 : Math.round((amount / axis.max) * PLOT_HEIGHT);
  const everyLabel = Math.ceil(count / 8);
  const idle =
    METRICS.every((option) => usageAmount(chart.total, option.value) === 0) &&
    !usagePartial(chart.total, "cost");

  return (
    // The width left of the axis values is what `cqw` measures in the labels.
    <div className="@container isolate ms-10 mt-6">
      <div className="relative" style={{ height: PLOT_HEIGHT }}>
        {axis.ticks.map((tick) => (
          <div
            key={tick}
            aria-hidden
            className="absolute inset-x-0 border-t"
            style={{ bottom: toPixels(tick) }}
          >
            <span className="absolute end-full me-2 -translate-y-1/2 text-3xs whitespace-nowrap tabular-nums">
              {text.short(tick, metric)}
            </span>
          </div>
        ))}
        {idle ? (
          <p className="absolute inset-0 flex items-center justify-center">
            <T>No activity in this window.</T>
          </p>
        ) : null}
        <ToggleGroupPrimitive
          aria-label={gt`Usage by day`}
          value={pinnedDay === null ? [] : [pinnedDay]}
          onValueChange={(next) => onPinDay(next[0] ?? null)}
          onPointerLeave={() => onPointDay(null)}
          className="absolute inset-0 flex"
        >
          {chart.days.map((day, index) => {
            const amount = usageAmount(day, metric);
            const partial = usagePartial(day, metric);
            const shares = dayShares(chart, day, metric);
            const height = amount === 0 ? 0 : Math.max(LEAST_HEIGHT, toPixels(amount));
            const top = height + (partial ? LEAST_HEIGHT : 0);
            return (
              <TogglePrimitive
                key={day.day}
                value={day.day}
                aria-label={[
                  text.day(day.day),
                  ...METRICS.map((option) => text.figure(day, option.value)),
                  ...(chart.split ? chart.rows : []).flatMap((row) => {
                    const figures = rowFigures(chart, row, day.day);
                    if (usageAmount(figures, metric) === 0 && !usagePartial(figures, metric)) {
                      return [];
                    }
                    const bot = row.botId === null ? undefined : botsById.get(row.botId);
                    return `${bot?.name ?? gt`Other bots`} ${text.figure(figures, metric)}`;
                  }),
                ].join(", ")}
                onPointerEnter={(event) => {
                  // A finger pins the day instead; it would leave this one behind.
                  if (event.pointerType !== "touch") onPointDay(day.day);
                }}
                onFocus={(event) => {
                  if (event.currentTarget.matches(":focus-visible")) onPointDay(day.day);
                }}
                onBlur={() => onPointDay(null)}
                className="flex min-w-0 flex-1 cursor-pointer flex-col items-center justify-end rounded-sm hover:bg-foreground/4 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-pressed:bg-foreground/6"
              >
                {top === 0 ? (
                  <span className="h-0.5 w-7/10 max-w-6 bg-foreground/10 forced-color-adjust-none" />
                ) : (
                  <span
                    className={cn(
                      "flex w-7/10 max-w-6 origin-bottom flex-col-reverse overflow-hidden rounded-t transition-[scale,opacity] ease-drawer forced-color-adjust-none starting:scale-y-0 motion-reduce:transition-none",
                      // Gaps would eat a bar that is only a few pixels high.
                      height > shares.length * 4 && "gap-px",
                      shownDay !== null && shownDay !== day.day && "opacity-30",
                    )}
                    style={{
                      height: top,
                      transitionDuration: "500ms, 150ms",
                      transitionDelay: `${(index / count) * 350}ms, 0ms`,
                    }}
                  >
                    {shares.map((share) => {
                      const bot = share.botId === null ? undefined : botsById.get(share.botId);
                      const key = share.botId ?? "others";
                      return (
                        <span
                          key={key}
                          className={cn(
                            "bot-tone transition-opacity duration-150 motion-reduce:transition-none",
                            bot === undefined ? othersClassName : "bg-bot",
                            pointedRow !== null && pointedRow !== key && "opacity-30",
                          )}
                          style={{
                            flex: `${share.percent} 1 0`,
                            ...(bot === undefined ? {} : botToneStyle(bot.avatarHue)),
                          }}
                        />
                      );
                    })}
                    {partial ? <span className="h-1 shrink-0" style={unknownStripes} /> : null}
                  </span>
                )}
                {top === 0 ? null : (
                  <span
                    className={cn(
                      "pointer-events-none absolute z-10 text-3xs leading-3 whitespace-nowrap text-foreground tabular-nums",
                      day.day === (shownDay ?? highest)
                        ? "block"
                        : count <= 7
                          ? "hidden @sm/usage:block"
                          : count <= 14
                            ? "hidden @2xl/usage:block"
                            : "hidden",
                    )}
                    style={{ bottom: top + 2, textShadow: halo, ...overDay(index, count) }}
                  >
                    {amount === 0 ? "" : text.short(amount, metric)}
                    {partial ? "+" : ""}
                  </span>
                )}
              </TogglePrimitive>
            );
          })}
        </ToggleGroupPrimitive>
      </div>
      <div aria-hidden className="relative mt-1 h-4 text-3xs">
        {chart.days.map((day, index) => {
          const back = count - 1 - index;
          if (back % everyLabel !== 0) return null;
          return (
            <span
              key={day.day}
              className={cn(
                "absolute whitespace-nowrap",
                back % (everyLabel * 3) !== 0 && "hidden @xl/usage:block",
                back === 0 && "font-medium text-foreground",
              )}
              style={overDay(index, count)}
            >
              {text.day(day.day)}
            </span>
          );
        })}
      </div>
    </div>
  );
}
