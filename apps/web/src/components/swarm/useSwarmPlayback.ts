import { useEffect, useState } from "react";

import { stepAt } from "./liveSwarm.logic";

const EVEN_STEP_MS = 480;
/** With the real pace a minute takes this fraction of itself, within these bounds for one step. */
const REAL_PACE = 1 / 40;
const SHORTEST_STEP_MS = 60;
const LONGEST_STEP_MS = 1_600;

const SPEEDS = [1, 2, 4] as const;

/**
 * Plays a swarm back step by step. Without a step of its own it shows the present: whatever comes
 * in while the swarm runs, or how it all ended.
 */
export function useSwarmPlayback({
  steps,
  running,
  startsEven,
}: {
  readonly steps: ReadonlyArray<number>;
  readonly running: boolean;
  /** Every step takes as long as any other unless the viewer wants the real pace. */
  readonly startsEven: boolean;
}) {
  const [step, setStep] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [pickedEven, setPickedEven] = useState<boolean | null>(null);
  const even = pickedEven ?? startsEven;
  const last = Math.max(0, steps.length - 1);
  const index = step === null ? last : Math.min(step, last);

  const moveTo = (next: number) => {
    const wanted = Math.min(last, Math.max(0, next));
    // The end of a swarm that still runs is the present, which goes on by itself.
    setStep(wanted === last && running ? null : wanted);
  };

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- a timer is what turns the pages of the playback
  useEffect(() => {
    if (!playing || step === null) return;
    const gap = (steps[index + 1] ?? steps[index] ?? 0) - (steps[index] ?? 0);
    const pause = even
      ? EVEN_STEP_MS
      : Math.min(LONGEST_STEP_MS, Math.max(SHORTEST_STEP_MS, gap * REAL_PACE));
    const timer = setTimeout(() => {
      const next = index + 1;
      if (next >= last) setPlaying(false);
      setStep(next >= last && running ? null : Math.min(next, last));
    }, pause / speed);
    return () => clearTimeout(timer);
  }, [playing, step, index, last, steps, even, speed, running]);

  return {
    index,
    last,
    /** The present is shown, and it moves on by itself. */
    live: step === null && running,
    /** Nothing was picked: the newest state is shown. */
    present: step === null,
    playing: playing && step !== null,
    speed,
    even,
    play: () => {
      if (step === null || index >= last) setStep(0);
      setPlaying(true);
    },
    pause: () => setPlaying(false),
    seek: (next: number) => {
      setPlaying(false);
      moveTo(next);
    },
    seekTime: (time: number) => {
      setPlaying(false);
      moveTo(stepAt(steps, time));
    },
    toPresent: () => {
      setPlaying(false);
      setStep(null);
    },
    changeSpeed: () => setSpeed(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!),
    setEven: (next: boolean) => setPickedEven(next),
  };
}

export type SwarmPlayback = ReturnType<typeof useSwarmPlayback>;
