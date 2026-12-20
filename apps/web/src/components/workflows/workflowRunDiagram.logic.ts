import type { WorkflowBeat, WorkflowFeedRow } from "@stego-dev/client-runtime/workflows";

/** A node's state, in the feed's own colours. `quiet` waits without working: a sleep, a wait, a queue. */
export type WorkflowDiagramTone = "working" | "input" | "quiet" | "done" | "failed";

export interface WorkflowDiagramNode {
  /** The key the run's feed picks a step by, so the diagram and the feed select together. */
  readonly key: string;
  readonly kind: WorkflowBeat["kind"] | "quick";
  readonly name: string;
  /** A quick row folds several steps; their names, in the order they ran. One for other kinds. */
  readonly names: ReadonlyArray<string>;
  readonly tone: WorkflowDiagramTone;
  readonly attempts: number;
  /** Running steps count in whole seconds: their tenths would only flicker. */
  readonly durationMs: number;
  readonly startMs: number;
  /** Still under way, so its duration counts on. */
  readonly live: boolean;
  /** The run a `run` node invoked and waits for. */
  readonly childTitle: string | null;
  readonly childWorkflow: string | null;
}

export interface WorkflowDiagramWave {
  readonly key: string;
  readonly nodes: ReadonlyArray<WorkflowDiagramNode>;
  /** More than one step was under way at the same time. */
  readonly parallel: boolean;
}

export interface WorkflowDiagramWindow {
  /** The first wave the middle hides. */
  readonly hiddenStart: number;
  /** How many waves the middle hides, and how many steps they hold. 0 shows every wave. */
  readonly hiddenCount: number;
  readonly hiddenSteps: number;
}

export interface WorkflowDiagramSwarmState {
  readonly tone: WorkflowDiagramTone;
  readonly count: number;
  readonly retries: number;
  readonly key: string;
  readonly wave: number;
}

// Past this many waves the middle of the run folds away; both ends of the story stay visible.
const WAVES_SHOWN = 12;
const HEAD_WAVES = 4;
const TAIL_WAVES = 6;
const SWARM_ORDER: ReadonlyArray<WorkflowDiagramTone> = [
  "working",
  "quiet",
  "input",
  "failed",
  "done",
];
const MASTER_SWARM_JOB_STEP_PREFIX = "dispatch/job/";

export function masterSwarmJobIdFromStepName(name: string): string | null {
  if (!name.startsWith(MASTER_SWARM_JOB_STEP_PREFIX)) return null;
  const encoded = name.slice(MASTER_SWARM_JOB_STEP_PREFIX.length);
  if (encoded === "") return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

export function workflowDiagramIsMasterSwarm(
  rows: ReadonlyArray<WorkflowFeedRow>,
  loose: ReadonlyArray<{ readonly kind?: string | undefined }> = [],
): boolean {
  if (loose.some((question) => question.kind === "master-swarm-plan")) return true;
  let plan = false;
  let validation = false;
  const see = (name: string, kind: string) => {
    plan ||= name === "plan" && kind === "agent";
    validation ||= plan && name === "validate-plan" && kind === "step";
  };
  for (const row of rows) {
    if (row.kind === "quick") {
      for (const step of row.steps) see(step.name, step.kind);
      continue;
    }
    const beats = row.kind === "together" ? row.beats : [row];
    for (const beat of beats) see(beat.name, beat.kind);
  }
  return validation;
}

const wholeSeconds = (ms: number) => Math.max(1000, Math.round(ms / 1000) * 1000);

const stepKey = (name: string) => `step:${name}`;
const quickKey = (steps: ReadonlyArray<{ readonly name: string }>) =>
  `quick:${steps[0]?.name ?? "quick"}`;
const questionKey = (name: string) => `question:${name}`;

const toneOf = (
  beat: Pick<WorkflowBeat, "kind" | "status">,
  asks: boolean,
): WorkflowDiagramTone => {
  if (beat.status === "failed") return "failed";
  if (beat.status !== "running") return "done";
  if (asks || beat.kind === "ask") return "input";
  if (beat.kind === "sleep" || beat.kind === "wait" || beat.kind === "queue") return "quiet";
  return "working";
};

const nodeOf = (beat: WorkflowBeat, asks: boolean): WorkflowDiagramNode => {
  const live = beat.status === "running";
  return {
    key: stepKey(beat.name),
    kind: beat.kind,
    name: beat.name,
    names: [beat.name],
    tone: toneOf(beat, asks),
    attempts: beat.attempts,
    durationMs: live ? wholeSeconds(beat.endMs - beat.startMs) : beat.endMs - beat.startMs,
    startMs: beat.startMs,
    live,
    childTitle: beat.childRun?.title ?? null,
    childWorkflow: beat.childRun?.workflow ?? null,
  };
};

/**
 * The run's feed as waves: one per row, parallel steps side by side. No edges are drawn between
 * waves — the flow downward is time, not dependency, since the steps of an imperative workflow
 * do not declare what they wait on. Questions asked whose step is not in the rows yet close the
 * diagram, as what is happening now.
 */
export function workflowDiagramWaves(input: {
  readonly rows: ReadonlyArray<WorkflowFeedRow>;
  /** The names of the run's open questions, so their beats read as waiting on a person. */
  readonly questions: ReadonlyArray<string>;
  /** Open questions whose step is not in the rows yet. */
  readonly loose: ReadonlyArray<{ readonly name: string; readonly askedAt: string }>;
  readonly nowMs: number;
}): ReadonlyArray<WorkflowDiagramWave> {
  const open = new Set(input.questions);
  const waves: WorkflowDiagramWave[] = [];
  for (const row of input.rows) {
    if (row.kind === "quick") {
      const key = quickKey(row.steps);
      waves.push({
        key,
        parallel: false,
        nodes: [
          {
            key,
            kind: "quick",
            name: row.steps.map((step) => step.name).join(" · "),
            names: row.steps.map((step) => step.name),
            tone: "done",
            attempts: 1,
            durationMs: Math.max(0, row.endMs - row.startMs),
            startMs: row.startMs,
            live: false,
            childTitle: null,
            childWorkflow: null,
          },
        ],
      });
      continue;
    }
    if (row.kind === "together") {
      waves.push({
        key: row.beats[0]?.name ?? "together",
        parallel: row.beats.length > 1,
        nodes: row.beats.map((beat) => nodeOf(beat, open.has(beat.name))),
      });
      continue;
    }
    waves.push({
      key: row.name,
      parallel: false,
      nodes: [nodeOf(row, open.has(row.name))],
    });
  }
  if (input.loose.length > 0) {
    waves.push({
      key: "asking",
      parallel: input.loose.length > 1,
      nodes: input.loose.map((question) => {
        const startMs = Date.parse(question.askedAt);
        return {
          key: questionKey(question.name),
          kind: "ask" as const,
          name: question.name,
          names: [question.name],
          tone: "input" as const,
          attempts: 1,
          durationMs: wholeSeconds(Math.max(0, input.nowMs - startMs)),
          startMs,
          live: true,
          childTitle: null,
          childWorkflow: null,
        };
      }),
    });
  }
  return waves;
}

export function workflowDiagramSwarm(input: {
  readonly rows: ReadonlyArray<WorkflowFeedRow>;
  readonly questions: ReadonlyArray<string>;
  readonly loose: ReadonlyArray<{ readonly name: string }>;
}): ReadonlyArray<WorkflowDiagramSwarmState> {
  const open = new Set(input.questions);
  const states = new Map<WorkflowDiagramTone, WorkflowDiagramSwarmState>();
  const note = (tone: WorkflowDiagramTone, key: string, wave: number, attempts: number): void => {
    const retries = Math.max(0, attempts - 1);
    const state = states.get(tone);
    if (state === undefined) {
      states.set(tone, { tone, count: 1, retries, key, wave });
      return;
    }
    states.set(tone, {
      tone,
      count: state.count + 1,
      retries: state.retries + retries,
      key,
      wave,
    });
  };
  input.rows.forEach((row, wave) => {
    if (row.kind === "quick") {
      const key = quickKey(row.steps);
      for (const step of row.steps) {
        note(toneOf(step, open.has(step.name)), key, wave, step.attempts);
      }
      return;
    }
    const beats = row.kind === "together" ? row.beats : [row];
    for (const beat of beats) {
      note(toneOf(beat, open.has(beat.name)), stepKey(beat.name), wave, beat.attempts);
    }
  });
  for (const question of input.loose) {
    note("input", questionKey(question.name), input.rows.length, 1);
  }
  return SWARM_ORDER.flatMap((tone) => {
    const state = states.get(tone);
    return state === undefined ? [] : [state];
  });
}

/**
 * Where a long run's middle folds away: the first waves and the last stay, since a live run is
 * read at its tail. Nothing still under way is ever hidden — while it runs the fold stays open
 * behind it, however long the run grows. Pure geometry: who expands or folds back is a view's
 * own state, so the fold sits in the same place either way.
 */
export function workflowDiagramWindow(
  waves: ReadonlyArray<WorkflowDiagramWave>,
): WorkflowDiagramWindow {
  const count = waves.length;
  const none = { hiddenStart: count, hiddenCount: 0, hiddenSteps: 0 };
  if (count <= WAVES_SHOWN) return none;
  const earliestLive = waves.findIndex((wave) => wave.nodes.some((node) => node.live));
  // The fold ends before the first live wave, or where the tail begins, whichever comes first.
  const hiddenEnd = Math.min(count - TAIL_WAVES, earliestLive === -1 ? count : earliestLive);
  const hiddenCount = Math.max(0, hiddenEnd - HEAD_WAVES);
  if (hiddenCount === 0) return none;
  let hiddenSteps = 0;
  for (const wave of waves.slice(HEAD_WAVES, HEAD_WAVES + hiddenCount)) {
    for (const node of wave.nodes) {
      hiddenSteps += node.kind === "quick" ? node.names.length : 1;
    }
  }
  return { hiddenStart: HEAD_WAVES, hiddenCount, hiddenSteps };
}
