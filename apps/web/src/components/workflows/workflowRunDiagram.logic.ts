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

// Past this many waves the middle of the run folds away; both ends of the story stay visible.
const WAVES_SHOWN = 12;
const HEAD_WAVES = 4;
const TAIL_WAVES = 6;

const wholeSeconds = (ms: number) => Math.max(1000, Math.round(ms / 1000) * 1000);

const toneOf = (beat: WorkflowBeat, asks: boolean): WorkflowDiagramTone => {
  if (beat.status === "failed") return "failed";
  if (beat.status !== "running") return "done";
  if (asks || beat.kind === "ask") return "input";
  if (beat.kind === "sleep" || beat.kind === "wait" || beat.kind === "queue") return "quiet";
  return "working";
};

const nodeOf = (beat: WorkflowBeat, asks: boolean): WorkflowDiagramNode => {
  const live = beat.status === "running";
  return {
    key: `step:${beat.name}`,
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
      const first = row.steps[0]?.name ?? "quick";
      waves.push({
        key: `quick:${first}`,
        parallel: false,
        nodes: [
          {
            key: `quick:${first}`,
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
          key: `question:${question.name}`,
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
