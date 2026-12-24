import {
  LIVE_SWARM_EVERYONE,
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  type LiveSwarmActivity,
  type LiveSwarmGroup,
  type LiveSwarmMemberState,
  type LiveSwarmPost,
} from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { swarmWorkerHue } from "../bots/botSwarmWorkers";
import { swarmTalk } from "./liveSwarm.logic";
import { SwarmStage, type StagePerson } from "./SwarmStage";
import { useLiveSwarmWords } from "./useLiveSwarmWords";

type Standing = LiveSwarmMemberState | LiveSwarmActivity["kind"] | null;

interface Beat {
  /** The master, then everyone else in the order of `CAST`. */
  readonly standings: readonly [Standing, Standing, Standing, Standing, Standing];
  readonly ms: number;
}

const CAST = ["server", "screens", "tests", "review"] as const;

/** A whole swarm in nine pictures. What is said in each of them has the same number. */
const BEATS: ReadonlyArray<Beat> = [
  { standings: ["thinking", null, null, null, null], ms: 1_700 },
  { standings: ["tool", "starting", "starting", "starting", "starting"], ms: 1_900 },
  { standings: ["waiting", "editing", "editing", "waiting", "waiting"], ms: 2_400 },
  { standings: ["waiting", "waiting", "editing", "waiting", "waiting"], ms: 2_600 },
  { standings: ["waiting", "waiting", "waiting", "running", "waiting"], ms: 2_600 },
  { standings: ["waiting", "editing", "waiting", "waiting", "waiting"], ms: 2_600 },
  { standings: ["waiting", "waiting", "waiting", "running", "reading"], ms: 2_600 },
  { standings: ["thinking", "waiting", "waiting", "waiting", "waiting"], ms: 2_600 },
  { standings: ["waiting", "retired", "retired", "retired", "retired"], ms: 4_200 },
];

const at = (beat: number) => new Date(beat * 1_000).toISOString();

/** Which picture is on. It rests on the last one when nobody should be distracted by it. */
function useBeat(playing: boolean) {
  const [index, setIndex] = useState(0);
  const still = useMediaQuery("(prefers-reduced-motion: reduce)") || !playing;
  const { ms } = BEATS[index]!;
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- a timer is what turns the pages of the demo
  useEffect(() => {
    if (still) return;
    const timer = setTimeout(() => setIndex((index + 1) % BEATS.length), ms);
    return () => clearTimeout(timer);
  }, [still, index, ms]);
  return still ? BEATS.length - 1 : index;
}

function standingOf(standing: Standing): Pick<StagePerson, "state" | "activity"> {
  switch (standing) {
    case null:
    case "waiting":
    case "starting":
    case "working":
    case "planned":
    case "needs_owner":
    case "paused":
    case "failed":
    case "retired":
      return { state: standing, activity: null };
    default:
      return { state: "working", activity: { kind: standing, detail: "" } };
  }
}

/** What a live swarm is, acted out on the stage a real one gets. */
export function SwarmDemo({
  hue,
  name,
  playing,
}: {
  readonly hue: number;
  readonly name: string;
  readonly playing: boolean;
}) {
  const gt = useGT();
  const words = useLiveSwarmWords();
  const beat = useBeat(playing);
  const names: Record<(typeof CAST)[number], string> = {
    server: gt({ context: "example member in a demo of a swarm" })`Server`,
    screens: gt({ context: "example member in a demo of a swarm" })`Screens`,
    tests: gt({ context: "example member in a demo of a swarm" })`Tests`,
    review: gt({ context: "example member in a demo of a swarm" })`Checker`,
  };
  const groups: ReadonlyArray<LiveSwarmGroup> = [
    {
      id: "build",
      name: gt({ context: "example group in a demo of a swarm" })`Build`,
      about: "",
      position: 0,
    },
    {
      id: "check",
      name: gt({ context: "example group in a demo of a swarm" })`Check`,
      about: "",
      position: 1,
    },
  ];
  const lines: ReadonlyArray<readonly [beat: number, from: string, to: string, body: string]> = [
    [1, LIVE_SWARM_LEAD, LIVE_SWARM_EVERYONE, gt`Here is the goal, and who takes which part.`],
    [3, "server", "screens", gt`The orders are ready at /api/orders.`],
    [4, "screens", "tests", gt`The list is on screen. Please try it.`],
    [5, "tests", "server", gt`An empty cart breaks the refund.`],
    [6, "server", "tests", gt`Fixed. Try it again.`],
    [7, "review", LIVE_SWARM_LEAD, gt`I checked everything myself. It holds.`],
    [8, LIVE_SWARM_LEAD, LIVE_SWARM_OWNER, gt`Done. Orders work from the cart to the refund.`],
  ];
  const posts = lines
    .filter(([when]) => when <= beat)
    .map(([when, from, to, body], index): LiveSwarmPost => ({
      seq: index + 1,
      from,
      to: [to],
      kind: "message",
      body,
      refs: [],
      taskId: null,
      createdAt: at(when),
    }));
  const { standings } = BEATS[beat]!;
  const person = (
    handle: string,
    index: number,
    who: Pick<StagePerson, "name" | "avatarHue" | "groupId">,
  ): StagePerson => ({
    handle,
    role: "",
    heldBy: null,
    resumesAt: null,
    posts: 0,
    ...who,
    ...standingOf(standings[index]!),
  });
  const people = [
    person(LIVE_SWARM_LEAD, 0, { name, avatarHue: hue, groupId: null }),
    ...CAST.map((handle, index) =>
      person(handle, index + 1, {
        name: names[handle],
        avatarHue: swarmWorkerHue(index, hue),
        groupId: index < 2 ? "build" : "check",
      }),
    ),
  ];
  const latest = posts.at(-1);
  const word =
    latest === undefined
      ? null
      : { seq: latest.seq, from: latest.from!, to: latest.to, body: latest.body };
  const nameOf = (handle: string) =>
    handle === LIVE_SWARM_OWNER
      ? gt({ context: "the person reading, as one party of a conversation" })`You`
      : handle === LIVE_SWARM_EVERYONE
        ? gt({ context: "everybody in a swarm, as the receiver of a message" })`Everyone`
        : (people.find((one) => one.handle === handle)?.name ?? handle);
  return (
    <SwarmStage
      people={people}
      groups={groups}
      talks={swarmTalk(posts, Infinity)}
      said={latest !== undefined && latest.createdAt === at(beat) && word !== null ? [word] : []}
      bubble={word}
      bubbleLeaves={false}
      words={words}
      nameOf={nameOf}
    />
  );
}
