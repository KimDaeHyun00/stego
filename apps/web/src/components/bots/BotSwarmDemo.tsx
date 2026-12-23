import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import type { BotFace } from "./BotAvatar";
import { BotSwarmMap } from "./BotSwarmMap";
import { swarmMapShape, type SwarmJobState, type SwarmStageState } from "./botSwarmRun.logic";
import { swarmWorkerHue } from "./botSwarmWorkers";

interface Beat {
  readonly master: BotFace;
  readonly jobs: readonly [SwarmJobState, SwarmJobState, SwarmJobState];
  readonly merge: SwarmStageState;
  readonly ms: number;
}

/** A whole swarm in six pictures: think, split, work side by side, hand over, bring together. */
const BEATS: ReadonlyArray<Beat> = [
  { master: "thinking", jobs: ["planned", "planned", "planned"], merge: "todo", ms: 1900 },
  { master: "working", jobs: ["working", "working", "waiting"], merge: "todo", ms: 2600 },
  { master: "working", jobs: ["done", "working", "waiting"], merge: "todo", ms: 1500 },
  { master: "working", jobs: ["done", "done", "working"], merge: "todo", ms: 2600 },
  { master: "working", jobs: ["done", "done", "done"], merge: "active", ms: 2400 },
  { master: "happy", jobs: ["done", "done", "done"], merge: "done", ms: 3600 },
];

const JOBS = ["api", "screens", "tests"] as const;
const SHAPE_WAVES = [["api", "screens"], ["tests"]];

/** Which picture is on. It rests on the last one when nobody should be distracted by it. */
function useBeat(playing: boolean): Beat {
  const [index, setIndex] = useState(0);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)") || !playing;
  const beat = BEATS[index]!;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- a timer is what turns the pages of the demo
  useEffect(() => {
    if (still) return;
    const timer = setTimeout(() => setIndex((index + 1) % BEATS.length), beat.ms);
    return () => clearTimeout(timer);
  }, [still, index, beat.ms]);
  return still ? BEATS[BEATS.length - 1]! : beat;
}

/** How a swarm works, acted out by the same map a real one gets. */
export function BotSwarmDemo({
  masterHue,
  masterLabel,
  playing,
}: {
  readonly masterHue: number;
  readonly masterLabel: string;
  readonly playing: boolean;
}) {
  const gt = useGT();
  const beat = useBeat(playing);
  const names = [
    gt({ context: "example job in a demo of a swarm" })`Server`,
    gt({ context: "example job in a demo of a swarm" })`Screens`,
    gt({ context: "example job in a demo of a swarm" })`Tests`,
  ];
  const shape = swarmMapShape(SHAPE_WAVES, new Map([["tests", ["api", "screens"]]]), true);
  return (
    <div aria-hidden className="opacity-80">
      <BotSwarmMap
        shape={shape}
        workers={JOBS.map((id, index) => ({
          id,
          label: names[index]!,
          hue: swarmWorkerHue(index, masterHue),
          state: beat.jobs[index]!,
          since: null,
          took: null,
        }))}
        masterHue={masterHue}
        masterFace={beat.master}
        masterLabel={masterLabel}
        merge={beat.merge}
      />
    </div>
  );
}
