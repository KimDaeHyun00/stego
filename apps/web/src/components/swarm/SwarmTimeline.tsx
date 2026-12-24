import {
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  type LiveSwarmGroup,
  type LiveSwarmMember,
  type LiveSwarmMemberState,
  type LiveSwarmPost,
} from "@stego-dev/contracts";
import { part, plural, T, useGT } from "gt-react";
import { useState, type PointerEvent, type ReactNode } from "react";

import { useMeasuredWidth } from "~/hooks/useMeasuredWidth";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { botToneStyle } from "../bots/BotMessage";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { DotMatrix } from "../DotMatrix";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { memberMark, stateAt, timeTicks, type StateSpan, type TimeScale } from "./liveSwarm.logic";
import { PersonFace } from "./LiveSwarmPeople";
import type { LiveSwarmWords } from "./useLiveSwarmWords";
import type { SwarmPeople } from "./useSwarmPeople";

/** Room for a face and a name before each lane. */
const NAMES_REM = 8.5;
const TICK_ROOM_PX = 104;
/** A lane is drawn in these units, whatever its width on the screen. */
const LANE_UNITS = 1000;
const LANE_HEIGHT = 8;
const SHORTEST_SPAN = 1.4;
/** Posts closer than this share of the lane are one dot. */
const SAME_DOT = 0.008;

/** What is drawn of each state, from the back to the front: rest is a hairline, work a full band. */
const BANDS: ReadonlyArray<{
  readonly state: LiveSwarmMemberState;
  readonly inset: number;
  readonly className: string;
  readonly swatch: string;
}> = [
  {
    state: "waiting",
    inset: 3.4,
    className: "fill-foreground/22",
    swatch: "h-px bg-foreground/40",
  },
  { state: "starting", inset: 2.4, className: "fill-bot/45", swatch: "h-1 bg-foreground/30" },
  // In a lane it has its member's own color, which in the legend would be nobody's.
  { state: "working", inset: 0, className: "fill-bot", swatch: "h-2 bg-foreground/60" },
  { state: "needs_owner", inset: 0, className: "fill-info", swatch: "h-2 bg-info" },
  { state: "paused", inset: 0, className: "fill-warning", swatch: "h-2 bg-warning" },
  { state: "failed", inset: 0, className: "fill-error", swatch: "h-2 bg-error" },
];

function bandPath(
  spans: ReadonlyArray<StateSpan>,
  state: LiveSwarmMemberState,
  inset: number,
  scale: TimeScale,
): string {
  return spans
    .filter((span) => span.state === state)
    .map((span) => {
      const from = scale.at(span.from) * LANE_UNITS;
      const to = Math.min(
        LANE_UNITS,
        Math.max(from + SHORTEST_SPAN, scale.at(span.to) * LANE_UNITS),
      );
      return `M${from.toFixed(1)} ${inset}H${to.toFixed(1)}V${LANE_HEIGHT - inset}H${from.toFixed(1)}Z`;
    })
    .join("");
}

interface PostDot {
  readonly along: number;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
}

function postDots(posts: ReadonlyArray<LiveSwarmPost>, scale: TimeScale): ReadonlyArray<PostDot> {
  const dots: Array<PostDot> = [];
  for (const post of posts) {
    const along = scale.at(Date.parse(post.createdAt));
    const last = dots.at(-1);
    if (last !== undefined && along - last.along < SAME_DOT)
      dots[dots.length - 1] = { ...last, posts: [...last.posts, post] };
    else dots.push({ along, posts: [post] });
  }
  return dots;
}

function Lane({
  handle,
  spans,
  posts,
  scale,
  until,
  people,
  words,
  picked,
  onOpenPerson,
  onOpenPost,
  onPoint,
  onSeek,
}: {
  readonly handle: string;
  readonly spans: ReadonlyArray<StateSpan>;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
  readonly scale: TimeScale;
  /** Where the playback stands; what comes later is still to happen. */
  readonly until: number;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly picked: boolean;
  readonly onOpenPerson: (handle: string) => void;
  readonly onOpenPost: (seq: number) => void;
  readonly onPoint: (point: { readonly handle: string; readonly along: number } | null) => void;
  readonly onSeek: (time: number) => void;
}) {
  const gt = useGT();
  const person = people.find(handle);
  const name = people.nameOf(handle);
  const along = (event: PointerEvent<HTMLElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - left) / Math.max(1, width)));
  };
  const label = (
    <>
      <PersonFace handle={handle} people={people} className="size-5" />
      <span className="min-w-0 truncate">{name}</span>
    </>
  );
  const labelClassName =
    "flex h-7 min-w-0 shrink-0 items-center gap-2 rounded-md pe-2 text-start text-xs font-medium text-foreground";
  return (
    <li
      style={person === undefined ? undefined : botToneStyle(person.hue)}
      className={cn(
        "bot-tone flex h-9 list-none items-center rounded-md",
        picked && "bg-foreground/4",
      )}
    >
      {person === undefined ? (
        <span className={labelClassName} style={{ width: `${NAMES_REM}rem` }}>
          {label}
        </span>
      ) : (
        <button
          type="button"
          aria-pressed={picked}
          onClick={() => onOpenPerson(handle)}
          className={cn(
            labelClassName,
            "cursor-pointer outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          )}
          style={{ width: `${NAMES_REM}rem` }}
        >
          {label}
        </button>
      )}
      <div
        className="relative h-full min-w-0 flex-1 cursor-crosshair touch-pan-y"
        onPointerMove={(event) => onPoint({ handle, along: along(event) })}
        onPointerLeave={() => onPoint(null)}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button") !== null) return;
          const { left, width } = event.currentTarget.getBoundingClientRect();
          onSeek(scale.timeAt((event.clientX - left) / Math.max(1, width)));
        }}
      >
        <svg
          aria-hidden
          viewBox={`0 0 ${LANE_UNITS} ${LANE_HEIGHT}`}
          preserveAspectRatio="none"
          className="absolute inset-x-0 top-1/2 -mt-1 h-2 w-full"
        >
          {BANDS.map(({ className, inset, state }) => {
            const path = bandPath(spans, state, inset, scale);
            return path === "" ? null : <path key={state} d={path} className={className} />;
          })}
        </svg>
        {postDots(posts, scale).map((dot) => {
          const first = dot.posts[0]!;
          const ahead = Date.parse(first.createdAt) > until;
          return (
            <SharedTooltipTrigger
              key={first.seq}
              render={
                <button
                  type="button"
                  aria-label={gt`Post ${{ number: first.seq }} by ${{ name }}`}
                  onClick={() => onOpenPost(first.seq)}
                  className="group/dot absolute top-1/2 -mt-2.5 -ml-2.5 flex size-5 cursor-pointer items-center justify-center rounded-full outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  style={{ left: `${dot.along * 100}%` }}
                />
              }
              label={
                <span className="flex max-w-64 flex-col gap-0.5">
                  <span className="font-medium">
                    {dot.posts.length === 1
                      ? `${words.clock(first.createdAt)} → ${people.names(first.to)}`
                      : `${words.clock(first.createdAt)} · ${gt`${plural(
                          { count: dot.posts.length },
                          {
                            one: part`${{ count: dot.posts.length }} post`,
                            other: part`${{ count: dot.posts.length }} posts`,
                          },
                        )}`}`}
                  </span>
                  <span className="line-clamp-3 wrap-anywhere">
                    {compactBotPreviewText(first.body)}
                  </span>
                </span>
              }
            >
              <span
                className={cn(
                  "rounded-full ring-2 ring-background transition-[scale,background-color] duration-150 group-hover/dot:scale-140 motion-reduce:transition-none",
                  dot.posts.length === 1 ? "size-1.75" : "size-2.25",
                  ahead ? "bg-foreground/35" : "bg-foreground",
                )}
              />
            </SharedTooltipTrigger>
          );
        })}
      </div>
    </li>
  );
}

/**
 * Who did what when, one lane for each of them, on one line of time. It is the same moment the stage
 * shows, and a press anywhere goes there.
 */
export function SwarmTimeline({
  members,
  groups,
  posts,
  spans,
  scale,
  even,
  time,
  live,
  people,
  words,
  pickedHandle,
  onSeek,
  onOpenPerson,
  onOpenPost,
}: {
  readonly members: ReadonlyArray<Pick<LiveSwarmMember, "handle" | "groupId">>;
  readonly groups: ReadonlyArray<LiveSwarmGroup>;
  readonly posts: ReadonlyArray<LiveSwarmPost>;
  readonly spans: ReadonlyMap<string, ReadonlyArray<StateSpan>>;
  readonly scale: TimeScale;
  readonly even: boolean;
  readonly time: number;
  readonly live: boolean;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly pickedHandle: string | null;
  readonly onSeek: (time: number) => void;
  readonly onOpenPerson: (handle: string) => void;
  readonly onOpenPost: (seq: number) => void;
}) {
  const locale = useFormattingLocale();
  const [frame, width] = useMeasuredWidth();
  const [point, setPoint] = useState<{ readonly handle: string; readonly along: number } | null>(
    null,
  );
  const place = (groupId: string | null) => {
    const index = groups.findIndex((group) => group.id === groupId);
    return index === -1 ? groups.length : index;
  };
  const rows = [
    LIVE_SWARM_OWNER,
    LIVE_SWARM_LEAD,
    ...members
      .filter((member) => member.handle !== LIVE_SWARM_LEAD)
      .toSorted((one, other) => place(one.groupId) - place(other.groupId))
      .map((member) => member.handle),
  ];
  const lane = `${NAMES_REM}rem`;
  const { seconds, ticks } = timeTicks(
    scale,
    even,
    Math.min(8, Math.max(2, Math.floor((width ?? 600) / TICK_ROOM_PX))),
  );
  const day = (at: number) =>
    new Date(at).toLocaleDateString(locale, { month: "numeric", day: "numeric" });
  const manyDays = day(scale.timeAt(0)) !== day(scale.timeAt(1));
  const happened = new Set([...spans.values()].flat().map((span) => span.state));
  const pointed = point === null ? null : scale.timeAt(point.along);
  const pointedState =
    point === null || pointed === null ? null : stateAt(spans.get(point.handle), pointed);
  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto overscroll-y-contain">
      <div className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-3 px-4 pt-8 pb-3 sm:px-6">
        <div className="relative min-w-0">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-y-0 end-0"
            style={{ insetInlineStart: lane }}
          >
            {ticks.map((tick) => (
              <span
                key={tick.time}
                className="absolute inset-y-0 w-px bg-border/60"
                style={{ left: `${tick.along * 100}%` }}
              />
            ))}
          </div>
          <ul className="relative flex min-w-0 flex-col">
            {rows.map((handle) => (
              <Lane
                key={handle}
                handle={handle}
                spans={spans.get(handle) ?? []}
                posts={posts.filter((post) => post.from === handle)}
                scale={scale}
                until={time}
                people={people}
                words={words}
                picked={handle === pickedHandle}
                onOpenPerson={onOpenPerson}
                onOpenPost={onOpenPost}
                onPoint={setPoint}
                onSeek={onSeek}
              />
            ))}
          </ul>
          <div
            ref={frame}
            aria-hidden
            className="pointer-events-none absolute inset-y-0 end-0"
            style={{ insetInlineStart: lane }}
          >
            {point === null || pointed === null ? null : (
              <Marker along={point.along} className="bg-foreground/30">
                <span className="tabular-nums">
                  {words.clock(new Date(pointed).toISOString(), seconds)}
                </span>
                {pointedState === null ? null : (
                  <span className="text-muted-foreground">
                    {`${people.nameOf(point.handle)} · ${words.memberState(pointedState)}`}
                  </span>
                )}
              </Marker>
            )}
            {live ? null : (
              <span
                className="absolute -inset-y-1 w-0.5 rounded-full bg-primary transition-[left] duration-150 ease-out motion-reduce:transition-none"
                style={{ left: `calc(${scale.at(time) * 100}% - 1px)` }}
              />
            )}
          </div>
        </div>
        <div
          className="relative h-4 text-2xs text-muted-foreground tabular-nums"
          style={{ marginInlineStart: lane }}
        >
          {ticks.map((tick, index) => (
            <span
              key={tick.time}
              className={cn(
                "absolute flex w-24 whitespace-nowrap",
                tick.along < 0.04
                  ? "justify-start"
                  : tick.along > 0.96
                    ? "-ml-24 justify-end"
                    : "-ml-12 justify-center",
              )}
              style={{ left: `${tick.along * 100}%` }}
            >
              {manyDays &&
              (index === 0 || day(tick.time) !== day(ticks[index - 1]?.time ?? tick.time))
                ? `${day(tick.time)} `
                : ""}
              {words.clock(new Date(tick.time).toISOString(), seconds)}
            </span>
          ))}
        </div>
        <ul className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-xs leading-5 text-muted-foreground">
          {BANDS.filter(({ state }) => happened.has(state)).map(({ state, swatch }) => (
            <li key={state} className="flex list-none items-center gap-1.5">
              {state === "needs_owner" || state === "paused" || state === "failed" ? (
                <DotMatrix
                  mark={memberMark({ state, activity: null, heldBy: null, resumesAt: null })}
                />
              ) : null}
              <span aria-hidden className={cn("w-4 rounded-full", swatch)} />
              {words.memberState(state)}
            </li>
          ))}
          <li className="flex list-none items-center gap-1.5">
            <span aria-hidden className="size-1.75 rounded-full bg-foreground" />
            <T context="legend of a timeline: a dot is one post">Post</T>
          </li>
        </ul>
      </div>
    </div>
  );
}

/** A hairline across every lane, with what it points at written above it. */
function Marker({
  along,
  className,
  children,
}: {
  readonly along: number;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <>
      <span
        className={cn("absolute inset-y-0 w-px", className)}
        style={{ left: `${along * 100}%` }}
      />
      <span
        className={cn(
          "absolute -top-7 z-10 flex w-64",
          along < 0.2
            ? "justify-start"
            : along > 0.8
              ? "-ml-64 justify-end"
              : "-ml-32 justify-center",
        )}
        style={{ left: `${along * 100}%` }}
      >
        <span className="flex max-w-full gap-1.5 truncate rounded-md dropdown-glass px-2 text-2xs leading-5 text-foreground">
          {children}
        </span>
      </span>
    </>
  );
}
