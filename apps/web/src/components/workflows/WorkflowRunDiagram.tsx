import { workflowStepTime, type WorkflowFeedRow } from "@stego-dev/client-runtime/workflows";
import type { WorkflowQuestion } from "@stego-dev/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { ChevronsUpDownIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useState } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { cn } from "../../lib/utils";
import { observeVisibleAnimation } from "../../lib/visibleAnimation";
import { arriveClassName, enableMotionAfterPaint } from "../bots/BotMessage";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { FlowDot } from "../FlowLine";
import { WorkflowChip } from "./WorkflowChip";
import { WorkflowMark } from "./WorkflowRunProgress";
import {
  masterSwarmJobIdFromStepName,
  workflowDiagramIsMasterSwarm,
  workflowDiagramSwarm,
  workflowDiagramWaves,
  workflowDiagramWindow,
  type WorkflowDiagramNode,
  type WorkflowDiagramSwarmState,
  type WorkflowDiagramTone,
  type WorkflowDiagramWave,
} from "./workflowRunDiagram.logic";

/** The feed's own marks for the same states. */
const TONE_MARK: Record<WorkflowDiagramTone, DotMatrixMark> = {
  working: "working",
  input: "approve",
  quiet: "queued",
  done: "done",
  failed: "failed",
};

/** Where the run goes on from its last step, in the pixels of the tail under the spine. */
const TAIL_LINE = { x1: 4, y1: 0, x2: 4, y2: 24 } as const;

function stateWord(tone: WorkflowDiagramTone, gt: ReturnType<typeof useGT>): string {
  switch (tone) {
    case "working":
      return gt({ context: "a workflow step is under way" })`working`;
    case "input":
      return gt({ context: "a workflow step waits on a person's answer" })`needs you`;
    case "quiet":
      return gt({ context: "a workflow step waits without working" })`waiting`;
    case "done":
      return gt({ context: "a workflow step finished" })`done`;
    case "failed":
      return gt({ context: "a workflow step failed" })`failed`;
  }
}

function swarmSummaryText(
  tone: WorkflowDiagramTone,
  count: number,
  gt: ReturnType<typeof useGT>,
): string {
  switch (tone) {
    case "working":
      return gt({ context: "how many workflow steps are under way" })`${{ count }} running`;
    case "quiet":
      return gt({ context: "how many workflow steps wait without working" })`${{ count }} waiting`;
    case "input":
      return gt({ context: "how many workflow steps wait on a person's answer" })`${plural(
        { count },
        {
          one: part`${{ count }} needs input`,
          other: part`${{ count }} need input`,
        },
      )}`;
    case "failed":
      return gt({ context: "how many workflow steps failed" })`${{ count }} failed`;
    case "done":
      return gt({ context: "how many workflow steps finished" })`${{ count }} done`;
  }
}

function retriesText(count: number, gt: ReturnType<typeof useGT>): string {
  return gt({ context: "how many times workflow steps were retried" })`${plural(
    { count },
    {
      one: part`${{ count }} retry`,
      other: part`${{ count }} retries`,
    },
  )}`;
}

function masterSwarmStepLabel(name: string, gt: ReturnType<typeof useGT>): string {
  switch (name) {
    case "plan":
      return gt`Planner`;
    case "validate-plan":
      return gt({
        context: "a master-swarm step validates the planner's output",
      })`Plan validation`;
    case "approve-plan":
      return gt`Plan approval`;
    case "dispatch":
      return gt`Dispatch`;
    default:
      return masterSwarmJobIdFromStepName(name) ?? name;
  }
}

function nodeLabel(
  node: WorkflowDiagramNode,
  masterSwarm: boolean,
  gt: ReturnType<typeof useGT>,
): string {
  if (node.childTitle !== null) return node.childTitle;
  if (!masterSwarm) return node.name;
  if (node.kind === "quick") {
    return node.names.map((name) => masterSwarmStepLabel(name, gt)).join(" · ");
  }
  return masterSwarmStepLabel(node.name, gt);
}

/** What a step is, for the few kinds that neither its state nor its name gives away. */
function KindMark({ node }: { readonly node: WorkflowDiagramNode }) {
  switch (node.kind) {
    case "ask":
      return (
        <MessageCircleQuestionIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      );
    case "run":
      return <WorkflowChip name={node.childWorkflow ?? node.name} />;
    case "agent":
    case "sleep":
    case "wait":
    case "queue":
    case "step":
    case "quick":
      return null;
  }
}

function SwarmSummaryButton({
  summary,
  onPick,
}: {
  readonly summary: WorkflowDiagramSwarmState;
  readonly onPick: (summary: WorkflowDiagramSwarmState) => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      onClick={() => onPick(summary)}
      className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md py-0.5 pe-1.5 text-xs whitespace-nowrap text-foreground/80 hover:text-foreground"
    >
      <WorkflowMark mark={TONE_MARK[summary.tone]} />
      <span key={summary.count} className="motion-safe:in-data-[motion=on]:animate-label-in">
        {swarmSummaryText(summary.tone, summary.count, gt)}
      </span>
      {summary.retries > 0 ? (
        <span className="text-muted-foreground">· {retriesText(summary.retries, gt)}</span>
      ) : null}
    </button>
  );
}

/** One step of the run: its state, name, how long it took or has taken, and retries if any. */
function DiagramNode({
  node,
  label,
  selected,
  current,
  onPick,
}: {
  readonly node: WorkflowDiagramNode;
  readonly label: string;
  /** The step someone picked, marked like the feed's own row. */
  readonly selected: boolean;
  /** What the pane beside the feed shows. */
  readonly current: boolean;
  readonly onPick: (key: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const duration = workflowStepTime(Math.max(0, node.durationMs), m, locale);
  return (
    <button
      type="button"
      aria-current={selected}
      onClick={() => onPick(node.key)}
      className={cn(
        "inline-flex min-w-0 max-w-60 cursor-pointer items-center gap-1.5 rounded-md border border-border px-2 py-1 text-left outline-hidden transition-[border-color,background-color,scale] duration-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-safe:active:scale-97 motion-reduce:transition-none",
        selected ? "bg-accent" : "bg-background hover:bg-accent/60",
        current && !selected ? "border-foreground/30" : null,
      )}
    >
      <WorkflowMark
        mark={node.kind === "sleep" && node.tone === "quiet" ? "scheduled" : TONE_MARK[node.tone]}
      />
      <KindMark node={node} />
      <span className="min-w-0 truncate text-xs text-foreground/85">{label}</span>
      {node.attempts > 1 ? (
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          <span aria-hidden>{gt`×${{ count: node.attempts }}`}</span>
          <span className="sr-only">{gt`${{ count: node.attempts }} attempts`}</span>
        </span>
      ) : null}
      {/* A duration that still grows stays out of the button's name. */}
      <span
        aria-hidden={node.live || undefined}
        className="shrink-0 text-xs text-muted-foreground tabular-nums"
      >
        {duration}
      </span>
      <span className="sr-only">{stateWord(node.tone, gt)}</span>
    </button>
  );
}

function WaveNodes({
  wave,
  focus,
  current,
  masterSwarm,
  onPick,
}: {
  readonly wave: WorkflowDiagramWave;
  readonly focus: string | null;
  readonly current: string | null;
  readonly masterSwarm: boolean;
  readonly onPick: (key: string) => void;
}) {
  const gt = useGT();
  if (!wave.parallel) {
    const node = wave.nodes[0];
    return node === undefined ? null : (
      // Inset like the chips a parallel wave groups, so every wave's first chip starts together.
      <div className="flex min-w-0 px-1.5 py-0.5">
        <DiagramNode
          node={node}
          label={nodeLabel(node, masterSwarm, gt)}
          selected={focus === node.key}
          current={current === node.key}
          onPick={onPick}
        />
      </div>
    );
  }
  return (
    <div
      role="group"
      aria-label={gt`${{ count: wave.nodes.length }} steps at the same time`}
      className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-lg glass-panel p-1.5"
    >
      {wave.nodes.map((node) => (
        <DiagramNode
          key={node.key}
          node={node}
          label={nodeLabel(node, masterSwarm, gt)}
          selected={focus === node.key}
          current={current === node.key}
          onPick={onPick}
        />
      ))}
    </div>
  );
}

/**
 * The shape of the run: its steps down a time axis — never dependency edges, which an
 * imperative workflow does not declare — with steps under way at the same time side by side.
 * A node picks its step in the run's feed, where what it produced shows. A long run's middle
 * folds away; both ends of the story stay visible, and nothing still running is ever hidden.
 */
export function WorkflowRunDiagram({
  rows,
  loose,
  questions,
  focus,
  current,
  live,
  nowMs,
  onPick,
}: {
  readonly rows: ReadonlyArray<WorkflowFeedRow>;
  /** Open questions whose step is not in the rows yet. */
  readonly loose: ReadonlyArray<WorkflowQuestion>;
  /** The names of the run's open questions. */
  readonly questions: ReadonlyArray<string>;
  /** The step someone picked in the run's feed. */
  readonly focus: string | null;
  /** What the pane beside the feed shows. */
  readonly current: string | null;
  /** The run has not ended, so time and the spine both go on. */
  readonly live: boolean;
  readonly nowMs: number;
  readonly onPick: (key: string) => void;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const waves = workflowDiagramWaves({ rows, questions, loose, nowMs });
  const swarm = workflowDiagramSwarm({ rows, questions, loose });
  const masterSwarm = workflowDiagramIsMasterSwarm(rows, loose);
  const fold = workflowDiagramWindow(waves);
  if (waves.length === 0) return null;
  const foldable = fold.hiddenCount > 0;
  const hiddenEnd = fold.hiddenStart + fold.hiddenCount;
  const pickSummary = (summary: WorkflowDiagramSwarmState) => {
    if (foldable && summary.wave >= fold.hiddenStart && summary.wave < hiddenEnd) {
      setExpanded(true);
    }
    onPick(summary.key);
  };
  // The fold sits at one index either way: where the hidden waves start while folded, and where
  // they end once opened, so the way back reads where those waves do.
  const foldAt = expanded ? hiddenEnd : fold.hiddenStart;
  const rowsList: Array<WorkflowDiagramWave | "fold"> = [];
  for (let index = 0; index < waves.length; index += 1) {
    if (foldable && index === foldAt) rowsList.push("fold");
    const hidden = foldable && !expanded && index >= fold.hiddenStart && index < hiddenEnd;
    if (!hidden) rowsList.push(waves[index]!);
  }
  if (foldable && foldAt >= waves.length) rowsList.push("fold");
  const lastRow = rowsList.length - 1;
  return (
    <nav ref={enableMotionAfterPaint} aria-label={gt`Step diagram`} className="min-w-0">
      {swarm.length > 0 ? (
        <ul
          aria-label={gt`Step states`}
          className="mt-0 mb-2 flex min-w-0 list-none flex-wrap items-center gap-1 p-0"
        >
          {swarm.map((summary) => (
            <li key={summary.tone}>
              <SwarmSummaryButton summary={summary} onPick={pickSummary} />
            </li>
          ))}
        </ul>
      ) : null}
      <ol>
        {rowsList.map((row, index) => {
          // The spine is a time axis: down is later, nothing more. It never draws what comes
          // next — while the run is live it just goes on.
          const spine = (
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute start-[3px] w-0.5 bg-border",
                index === 0 ? "top-3.5" : "top-0",
                index === lastRow && !live ? "h-3.5" : "bottom-0",
                index === 0 && index === lastRow ? "hidden" : null,
              )}
            />
          );
          if (row === "fold") {
            return (
              <li key="fold" className="relative ps-4 pb-1.5">
                {spine}
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setExpanded(!expanded)}
                  className="inline-flex cursor-pointer items-center gap-1 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  <ChevronsUpDownIcon aria-hidden className="size-3" />
                  {expanded
                    ? gt`Show fewer steps`
                    : gt`Show ${{ count: fold.hiddenSteps }} more steps`}
                </button>
              </li>
            );
          }
          return (
            <li
              key={row.key}
              className={cn(
                "relative ps-4 pb-1.5 last:pb-0 starting:-translate-y-1.5",
                arriveClassName,
              )}
            >
              {spine}
              <WaveNodes
                wave={row}
                focus={focus}
                current={current}
                masterSwarm={masterSwarm}
                onPick={onPick}
              />
            </li>
          );
        })}
      </ol>
      {live ? (
        <span ref={observeVisibleAnimation} aria-hidden className="relative block h-6">
          <span className="ms-[3px] block h-full w-0 border-s-2 border-dashed border-border" />
          {/* A paused run is still open, but nothing travels on from it. */}
          {swarm.some((summary) => summary.tone === "working") ? (
            <FlowDot line={TAIL_LINE} small className="bg-info" />
          ) : null}
        </span>
      ) : null}
    </nav>
  );
}
