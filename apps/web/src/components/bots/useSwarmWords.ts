import { useGT } from "gt-react";

import type { SwarmIntegrationView, SwarmRunJobCounts } from "./masterSwarm.logic";
import type { SwarmEnding, SwarmJobState, SwarmPhase, SwarmStageId } from "./botSwarmRun.logic";

/** What a job is doing, in one word for its row and for whoever cannot see its face. */
export function useSwarmJobWord(): (state: SwarmJobState) => string {
  const gt = useGT();
  return (state) => {
    switch (state) {
      case "planned":
        return gt({ context: "state of a swarm job" })`Planned`;
      case "waiting":
        return gt({ context: "state of a swarm job" })`Waiting its turn`;
      case "working":
        return gt({ context: "state of a swarm job" })`Working`;
      case "held":
        return gt({ context: "state of a swarm job" })`Paused`;
      case "done":
        return gt({ context: "state of a swarm job" })`Done`;
      case "failed":
        return gt({ context: "state of a swarm job" })`Failed`;
      case "blocked":
        return gt({ context: "state of a swarm job" })`Blocked`;
      case "cut":
        return gt({ context: "state of a swarm job" })`Stopped`;
      case "dropped":
        return gt({ context: "state of a swarm job" })`Not started`;
    }
  };
}

export function useSwarmPhaseWord(): (phase: SwarmPhase) => string {
  const gt = useGT();
  return (phase) => {
    switch (phase) {
      case "planning":
        return gt({ context: "state of a swarm" })`Planning`;
      case "asking":
        return gt({ context: "state of a swarm, its plan waits for the owner" })`Needs your OK`;
      case "working":
        return gt({ context: "state of a swarm" })`Working`;
      case "reviewing":
        return gt({ context: "state of a swarm" })`Reviewing`;
      case "merging":
        return gt({ context: "state of a swarm" })`Merging`;
      case "paused":
        return gt({ context: "state of a swarm" })`Paused`;
      case "done":
        return gt({ context: "state of a swarm" })`Done`;
      case "problem":
        return gt({ context: "state of a swarm that ended with something to fix" })`Needs a look`;
      case "finished":
        return gt({ context: "state of a swarm that ended, not known how well" })`Finished`;
      case "stopped":
        return gt({ context: "state of a swarm" })`Stopped`;
      case "cancelled":
        return gt({ context: "state of a swarm" })`Cancelled`;
    }
  };
}

export function useSwarmStageWord(): (stage: SwarmStageId) => string {
  const gt = useGT();
  return (stage) => {
    switch (stage) {
      case "plan":
        return gt({ context: "stage of a swarm" })`Plan`;
      case "approve":
        return gt({ context: "stage of a swarm, the owner approves the plan" })`Your OK`;
      case "work":
        return gt({ context: "stage of a swarm" })`Work`;
      case "review":
        return gt({ context: "stage of a swarm" })`Review`;
      case "merge":
        return gt({ context: "last stage of a swarm, bringing branches together" })`Merge`;
    }
  };
}

export function useSwarmCountsText(): (counts: SwarmRunJobCounts) => string {
  const gt = useGT();
  return (counts) => {
    const parts = [gt`${{ done: counts.done }} of ${{ total: counts.total }} jobs done`];
    if (counts.failed > 0) parts.push(gt`${{ count: counts.failed }} failed`);
    if (counts.blocked > 0) parts.push(gt`${{ count: counts.blocked }} blocked`);
    return parts.join(" · ");
  };
}

export function useSwarmPathsText(): (integration: SwarmIntegrationView) => string {
  const gt = useGT();
  return (integration) => {
    const count = integration.paths.length;
    switch (integration.status) {
      case "merged":
        return count === 1 ? gt`1 integrated path` : gt`${{ count }} integrated paths`;
      case "conflict":
        return count === 1 ? gt`1 conflicting path` : gt`${{ count }} conflicting paths`;
      case "blocked":
      case "unchanged":
        return count === 1 ? gt`1 related path` : gt`${{ count }} related paths`;
    }
  };
}

/** How a finished run's branches came together, for one line of a list. */
export function useSwarmIntegrationText(): (integration: SwarmIntegrationView) => string {
  const gt = useGT();
  const paths = useSwarmPathsText();
  return (integration) => {
    switch (integration.status) {
      case "merged":
        return gt`integration merged`;
      case "unchanged":
        return gt`integration unchanged`;
      case "blocked":
        return gt`integration blocked`;
      case "conflict":
        return paths(integration);
    }
  };
}

/** Why a run ended with nothing built, in the owner's terms rather than the engine's. */
export function useSwarmEndingText(): (ending: SwarmEnding) => string {
  const gt = useGT();
  return (ending) => {
    switch (ending.kind) {
      case "rejected":
        return ending.reason === null
          ? gt`You turned the plan down`
          : gt`You turned the plan down: ${{ reason: ending.reason }}`;
      case "invalid-plan":
        return ending.reason === null
          ? gt`The plan could not be used`
          : gt`The plan could not be used: ${{ reason: ending.reason }}`;
      case "unanswered":
        return gt`The plan was never approved`;
      case "other":
        return ending.reason;
    }
  };
}
