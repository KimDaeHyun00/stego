import { LIVE_SWARM_LEAD, type LiveSwarmPost } from "@stego-dev/contracts";
import { formatDuration } from "@stego-dev/shared/orchestrationTimingCopy";
import { part, plural, T, useGT, useMessages } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  GanttChartIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  WaypointsIcon,
} from "lucide-react";
import { useState, type CSSProperties } from "react";

import { useNowSecond } from "~/hooks/useNowSecond";
import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import { Segmented } from "../Segmented";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  hasLongGap,
  memberSpans,
  stateAt,
  swarmSteps,
  swarmTalk,
  timeScale,
  type LiveSwarmPhase,
  type ShownSwarm,
} from "./liveSwarm.logic";
import { SwarmStage, type StagePerson, type StageWord } from "./SwarmStage";
import { SwarmTimeline } from "./SwarmTimeline";
import type { LiveSwarmWords } from "./useLiveSwarmWords";
import type { SwarmPeople } from "./useSwarmPeople";
import { useSwarmPlayback, type SwarmPlayback } from "./useSwarmPlayback";

/** So many words at most travel over the stage at once. */
const SAID_AT_ONCE = 4;

type GraphView = "stage" | "timeline";

const wordOf = (post: LiveSwarmPost): StageWord => ({
  seq: post.seq,
  from: post.from ?? LIVE_SWARM_LEAD,
  to: post.to,
  body: post.body,
});

function BarButton({
  label,
  onClick,
  disabled,
  className,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-sm"
          variant="ghost-muted"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          className={cn(className)}
        />
      }
      label={label}
    >
      {children}
    </SharedTooltipTrigger>
  );
}

/** Goes back to any moment of the swarm, and plays it from there. */
function PlaybackBar({
  playback,
  running,
  time,
  start,
  words,
}: {
  readonly playback: SwarmPlayback;
  readonly running: boolean;
  readonly time: number;
  readonly start: number;
  readonly words: LiveSwarmWords;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { even, index, last, live, playing, speed } = playback;
  const ratio = last === 0 ? 1 : index / last;
  const elapsed = Math.max(0, time - start);
  const at = `${words.clock(new Date(time).toISOString())} · ${
    elapsed < 1_000 ? gt`Start` : formatDuration(elapsed, messages)
  }`;
  return (
    <div className="mx-auto flex w-full max-w-5xl shrink-0 items-center gap-1 px-3 pt-1 sm:px-5">
      <BarButton
        label={gt`Back to the start`}
        disabled={index === 0}
        onClick={() => playback.seek(0)}
        className="@max-md/swarm:hidden"
      >
        <SkipBackIcon aria-hidden />
      </BarButton>
      <BarButton
        label={gt`One step back`}
        disabled={index === 0}
        onClick={() => playback.seek(index - 1)}
        className="@max-md/swarm:hidden"
      >
        <ChevronLeftIcon aria-hidden />
      </BarButton>
      <BarButton
        label={playing ? gt`Pause` : gt`Play from here`}
        disabled={last === 0}
        onClick={playing ? playback.pause : playback.play}
      >
        {playing ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden className="fill-current" />}
      </BarButton>
      <BarButton
        label={gt`One step on`}
        disabled={index === last}
        onClick={() => playback.seek(index + 1)}
        className="@max-md/swarm:hidden"
      >
        <ChevronRightIcon aria-hidden />
      </BarButton>
      <input
        type="range"
        min={0}
        max={Math.max(1, last)}
        value={last === 0 ? 1 : index}
        disabled={last === 0}
        aria-label={gt`Moment of the swarm`}
        aria-valuetext={at}
        onChange={(event) => playback.seek(event.currentTarget.valueAsNumber)}
        className="settings-slider mx-1.5 min-w-0 flex-1"
        style={
          {
            "--settings-slider-progress": `${ratio * 100}%`,
            "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
          } as CSSProperties
        }
      />
      <span className="min-w-28 shrink-0 text-end text-xs text-muted-foreground tabular-nums @max-xl/swarm:hidden">
        {at}
      </span>
      <SharedTooltipTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Playback speed: ${{ speed }}×`}
            onClick={playback.changeSpeed}
            className="w-9"
          />
        }
        label={gt`Playback speed`}
      >
        <span className="tabular-nums">{`${speed}×`}</span>
      </SharedTooltipTrigger>
      <SharedTooltipTrigger
        render={
          <Button
            size="xs"
            variant={even ? "secondary" : "ghost-muted"}
            aria-pressed={even}
            onClick={() => playback.setEven(!even)}
            className="@max-lg/swarm:hidden"
          />
        }
        label={
          even
            ? gt`Every step takes the same time. Press for the real pace.`
            : gt`Runs at the pace it really had. Press to skip the waiting.`
        }
      >
        <T context="playback setting: long pauses are cut short">Skip pauses</T>
      </SharedTooltipTrigger>
      {running ? (
        <Button
          size="xs"
          variant={live ? "secondary" : "outline"}
          aria-pressed={live}
          onClick={playback.toPresent}
        >
          <DotMatrix mark={live ? "running" : "idle"} />
          <T context="shows a swarm as it is right now">Live</T>
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The swarm in motion: who talks to whom, or who did what when. Both show the same moment, and the
 * bar below them goes back to any earlier one.
 */
export function LiveSwarmGraph({
  view,
  phase,
  running,
  people,
  words,
  pickedHandle,
  onOpenPerson,
  onOpenPost,
}: {
  readonly view: ShownSwarm;
  readonly phase: LiveSwarmPhase;
  readonly running: boolean;
  readonly people: SwarmPeople;
  readonly words: LiveSwarmWords;
  readonly pickedHandle: string | null;
  readonly onOpenPerson: (handle: string) => void;
  readonly onOpenPost: (seq: number) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const now = useNowSecond();
  const [shown, setShown] = useState<GraphView>("stage");
  const { groups, members, moments, posts } = view;
  /** What was there before this was opened was said long ago and does not travel again. */
  const [openedAt] = useState(() => posts.at(-1)?.seq ?? 0);
  const steps = swarmSteps(view);
  const start = steps[0] ?? now;
  const end = running ? Math.max(now, steps.at(-1) ?? now) : (steps.at(-1) ?? now);
  const playback = useSwarmPlayback({ steps, running, startsEven: hasLongGap(steps, end) });
  const time = playback.present ? end : (steps[playback.index] ?? end);
  const spans = memberSpans(moments, end);
  const told = posts.filter((post) => post.from !== null);
  const before = playback.present
    ? told
    : told.filter((post) => Date.parse(post.createdAt) <= time);
  const latest = before.at(-1);
  const written = new Map<string, number>();
  for (const { from } of before) if (from !== null) written.set(from, (written.get(from) ?? 0) + 1);
  const cast: ReadonlyArray<StagePerson> = members.map((member) =>
    playback.present
      ? { ...member, posts: member.postCount }
      : {
          ...member,
          state: stateAt(spans.get(member.handle), time),
          activity: null,
          heldBy: null,
          resumesAt: null,
          posts: written.get(member.handle) ?? 0,
        },
  );
  const said = (
    playback.present
      ? told.filter((post) => post.seq > openedAt)
      : before.filter((post) => Date.parse(post.createdAt) === time)
  )
    .slice(-SAID_AT_ONCE)
    .map(wordOf);
  const took = end - start;

  return (
    <div
      role="group"
      aria-label={gt`The swarm in motion`}
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.target instanceof HTMLInputElement || event.altKey || event.ctrlKey) return;
        if (event.key === "ArrowLeft") playback.seek(playback.index - 1);
        else if (event.key === "ArrowRight") playback.seek(playback.index + 1);
        else return;
        event.preventDefault();
      }}
    >
      <div className="mx-auto flex w-full max-w-5xl shrink-0 items-center gap-3 px-4 pt-3 sm:px-6">
        <Segmented
          size="sm"
          label={gt`What the graph shows`}
          value={shown}
          onChange={setShown}
          options={[
            {
              value: "stage",
              icon: WaypointsIcon,
              label: <T context="graph of a swarm: who talks to whom">Conversations</T>,
            },
            {
              value: "timeline",
              icon: GanttChartIcon,
              label: <T context="graph of a swarm: who did what when">Timeline</T>,
            },
          ]}
        />
        <span className="min-w-0 flex-1 truncate text-end text-xs text-muted-foreground tabular-nums">
          {gt`${plural(
            { count: before.length },
            {
              one: part`${{ count: before.length }} post`,
              other: part`${{ count: before.length }} posts`,
            },
          )}`}
          {took < 1_000 ? null : (
            <span className="@max-md/swarm:hidden">{` · ${formatDuration(took, messages)}`}</span>
          )}
        </span>
      </div>
      {shown === "stage" ? (
        <div className="min-h-64 flex-1">
          <SwarmStage
            people={cast}
            groups={groups}
            talks={swarmTalk(posts, playback.present ? Infinity : time)}
            said={said}
            bubble={
              latest === undefined || (playback.present && latest.seq <= openedAt)
                ? null
                : wordOf(latest)
            }
            bubbleLeaves={playback.live}
            words={words}
            nameOf={people.nameOf}
            pickedHandle={pickedHandle}
            onPick={onOpenPerson}
            onOpenPost={onOpenPost}
          >
            {members.length > 1 ? null : (
              <p className="absolute inset-x-6 top-1/2 mt-14 text-center text-sm leading-6 text-balance text-muted-foreground">
                {phase === "planning" ? (
                  gt`${{ bot: people.nameOf(LIVE_SWARM_LEAD) }} is choosing the team. Everyone takes their seat here as they join.`
                ) : (
                  <T>Nobody joined this swarm.</T>
                )}
              </p>
            )}
          </SwarmStage>
        </div>
      ) : (
        <SwarmTimeline
          members={members}
          groups={groups}
          posts={told}
          spans={spans}
          scale={timeScale(steps, end, playback.even)}
          even={playback.even}
          time={time}
          live={playback.present}
          people={people}
          words={words}
          pickedHandle={pickedHandle}
          onSeek={playback.seekTime}
          onOpenPerson={onOpenPerson}
          onOpenPost={onOpenPost}
        />
      )}
      <PlaybackBar playback={playback} running={running} time={time} start={start} words={words} />
    </div>
  );
}
