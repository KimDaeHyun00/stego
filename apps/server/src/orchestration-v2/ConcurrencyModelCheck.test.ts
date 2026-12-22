import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderFailoverChainId,
  ProviderInstanceId,
  ProviderPoolId,
  type ModelSelection,
  type ProviderFailoverChainHop,
} from "@stego-dev/contracts";

import {
  buildSwarmPlan,
  selectReadyWave,
  type SwarmJobStatus,
  type SwarmJobStatuses,
} from "../harness/SwarmPlan.ts";
import {
  decidePoolFailover,
  failoverChainCandidateIndexes,
  type PoolFailoverResolution,
  type ProviderFailoverChainHopResolution,
} from "./PoolFailoverDecision.ts";

function invariant(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

interface Transition<S> {
  readonly action: string;
  readonly next: S;
}

interface StateMachineSpec<S> {
  readonly name: string;
  readonly maxStates: number;
  readonly initialStates: ReadonlyArray<S>;
  readonly keyOf: (state: S) => string;
  readonly nextTransitions: (state: S) => ReadonlyArray<Transition<S>>;
  readonly checkInvariants: (
    state: S,
    step?: { readonly prev: S; readonly action: string },
  ) => void;
}

interface ExplorationReport {
  readonly visitedStates: number;
  readonly transitionsExplored: number;
  readonly maxDepth: number;
  readonly actionsCovered: ReadonlySet<string>;
  readonly truncated: boolean;
}

function reconstructTrace(
  parents: ReadonlyMap<string, { readonly prevKey: string | null; readonly action: string | null }>,
  leafKey: string,
): ReadonlyArray<string> {
  const trace: Array<string> = [];
  let cursor: string | null = leafKey;
  while (cursor !== null) {
    const entry = parents.get(cursor);
    if (!entry || entry.action === null) break;
    trace.push(entry.action);
    cursor = entry.prevKey;
  }
  return trace.reverse();
}

function exploreStateSpace<S>(spec: StateMachineSpec<S>): ExplorationReport {
  const parents = new Map<
    string,
    { readonly prevKey: string | null; readonly action: string | null }
  >();
  const queue: Array<{ readonly state: S; readonly key: string; readonly depth: number }> = [];
  const actionsCovered = new Set<string>();
  let transitionsExplored = 0;
  let maxDepth = 0;
  let truncated = false;

  for (const initial of spec.initialStates) {
    const key = spec.keyOf(initial);
    if (parents.has(key)) continue;
    try {
      spec.checkInvariants(initial);
    } catch (error) {
      throw new Error(
        `[${spec.name}] initial state invariant violation (${key}): ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    parents.set(key, { prevKey: null, action: null });
    queue.push({ state: initial, key, depth: 0 });
  }

  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head]!;
    if (current.depth > maxDepth) maxDepth = current.depth;
    const transitions = spec.nextTransitions(current.state);

    for (const transition of transitions) {
      transitionsExplored += 1;
      actionsCovered.add(transition.action);
      const nextKey = spec.keyOf(transition.next);
      try {
        spec.checkInvariants(transition.next, {
          prev: current.state,
          action: transition.action,
        });
      } catch (error) {
        const trace = [...reconstructTrace(parents, current.key), transition.action];
        throw new Error(
          `[${spec.name}] invariant violation after trace [${trace.join(" -> ")}] (state=${nextKey}): ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      if (parents.has(nextKey)) continue;
      if (parents.size >= spec.maxStates) {
        truncated = true;
        continue;
      }
      parents.set(nextKey, { prevKey: current.key, action: transition.action });
      queue.push({ state: transition.next, key: nextKey, depth: current.depth + 1 });
    }
  }

  return {
    visitedStates: parents.size,
    transitionsExplored,
    maxDepth,
    actionsCovered,
    truncated,
  };
}

type AccountKey = "acc-a" | "acc-b" | "acc-c" | "acc-disabled";
type PoolKey = "pool-primary" | "pool-backup";
type CooldownState = "none" | "rpm" | "quota";
type ThreadPhase = "idle" | "selected" | "running" | "limited" | "completed" | "cancelled";

interface PoolThreadState {
  readonly phase: ThreadPhase;
  readonly instanceId: AccountKey | null;
  readonly poolId: PoolKey;
  readonly chainHopIndex: number;
  readonly limitKind: CooldownState;
  readonly hasResetAt: boolean;
  readonly affinity: AccountKey | null;
  readonly leaseHeld: boolean;
}

interface PoolModelState {
  readonly stickyThread: boolean;
  readonly cooldowns: Readonly<Record<AccountKey, CooldownState>>;
  readonly inFlight: Readonly<Record<AccountKey, number>>;
  readonly threads: readonly [PoolThreadState, PoolThreadState];
}

const POOL_PRIMARY_ID = ProviderPoolId.make("pool-primary");
const POOL_BACKUP_ID = ProviderPoolId.make("pool-backup");
const CHAIN_ID = ProviderFailoverChainId.make("chain-primary-to-backup");

const ACCOUNT_IDS: Readonly<Record<AccountKey, ProviderInstanceId>> = {
  "acc-a": ProviderInstanceId.make("acc-a"),
  "acc-b": ProviderInstanceId.make("acc-b"),
  "acc-c": ProviderInstanceId.make("acc-c"),
  "acc-disabled": ProviderInstanceId.make("acc-disabled"),
};

const ACCOUNT_ENABLED: Readonly<Record<AccountKey, boolean>> = {
  "acc-a": true,
  "acc-b": true,
  "acc-c": true,
  "acc-disabled": false,
};

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

const ACCOUNT_DRIVER: Readonly<Record<AccountKey, ProviderDriverKind>> = {
  "acc-a": CODEX_DRIVER,
  "acc-b": CODEX_DRIVER,
  "acc-c": CLAUDE_DRIVER,
  "acc-disabled": CODEX_DRIVER,
};

const POOL_MEMBERS: Readonly<Record<PoolKey, ReadonlyArray<AccountKey>>> = {
  "pool-primary": ["acc-a", "acc-b", "acc-disabled"],
  "pool-backup": ["acc-c"],
};

const POOL_PROVIDER_IDS: Readonly<Record<PoolKey, ProviderPoolId>> = {
  "pool-primary": POOL_PRIMARY_ID,
  "pool-backup": POOL_BACKUP_ID,
};

// Intentionally includes duplicate hop (index 1) and cyclic back-edge (index 3)
// so production failoverChainCandidateIndexes is exhaustively tested for cycle rejection.
const FAILOVER_CHAIN_HOPS: ReadonlyArray<ProviderFailoverChainHop> = [
  { poolId: POOL_PRIMARY_ID, model: "gpt-5" },
  { poolId: POOL_PRIMARY_ID, model: "gpt-5" },
  { poolId: POOL_BACKUP_ID, model: "claude-sonnet" },
  { instanceId: ACCOUNT_IDS["acc-a"], model: "gpt-5" },
];

const ACTIVE_ACCOUNT_KEYS: ReadonlyArray<AccountKey> = ["acc-a", "acc-b", "acc-c"];
const ALL_ACCOUNT_KEYS: ReadonlyArray<AccountKey> = ["acc-a", "acc-b", "acc-c", "acc-disabled"];

function accountKeyFromId(instanceId: ProviderInstanceId): AccountKey {
  for (const key of ALL_ACCOUNT_KEYS) {
    if (ACCOUNT_IDS[key] === instanceId) return key;
  }
  throw new Error(`Unknown ProviderInstanceId: ${instanceId}`);
}

function poolKeyFromId(poolId: ProviderPoolId | undefined): PoolKey {
  if (poolId === POOL_BACKUP_ID) return "pool-backup";
  return "pool-primary";
}

function isAccountAvailable(state: PoolModelState, account: AccountKey): boolean {
  return ACCOUNT_ENABLED[account] && state.cooldowns[account] === "none";
}

function selectAccountInPool(
  state: PoolModelState,
  poolId: PoolKey,
  affinity: AccountKey | null,
  exclude?: AccountKey,
): AccountKey | null {
  const candidates = POOL_MEMBERS[poolId].filter(
    (account) => account !== exclude && isAccountAvailable(state, account),
  );
  if (candidates.length === 0) return null;

  if (state.stickyThread && affinity !== null && candidates.includes(affinity)) {
    return affinity;
  }

  // Non-sticky selection picks the least in-flight account; tie-break prefers non-affinity peer
  // to avoid sticking to a previous thread affinity when stickyThread is disabled.
  let best = candidates[0]!;
  for (const candidate of candidates.slice(1)) {
    const candidateLoad = state.inFlight[candidate];
    const bestLoad = state.inFlight[best];
    if (candidateLoad < bestLoad) {
      best = candidate;
    } else if (
      candidateLoad === bestLoad &&
      !state.stickyThread &&
      affinity !== null &&
      best === affinity &&
      candidate !== affinity
    ) {
      best = candidate;
    }
  }
  return best;
}

function replaceThread(
  threads: readonly [PoolThreadState, PoolThreadState],
  index: 0 | 1,
  nextThread: PoolThreadState,
): readonly [PoolThreadState, PoolThreadState] {
  return index === 0 ? [nextThread, threads[1]] : [threads[0], nextThread];
}

function adjustInFlight(
  inFlight: Readonly<Record<AccountKey, number>>,
  account: AccountKey,
  delta: 1 | -1,
): Readonly<Record<AccountKey, number>> {
  return {
    ...inFlight,
    [account]: inFlight[account] + delta,
  };
}

function poolModelKey(state: PoolModelState): string {
  const cd = `${state.cooldowns["acc-a"]},${state.cooldowns["acc-b"]},${state.cooldowns["acc-c"]}`;
  const inf = `${state.inFlight["acc-a"]},${state.inFlight["acc-b"]},${state.inFlight["acc-c"]}`;
  const ts = state.threads
    .map(
      (t) =>
        `${t.phase}:${t.instanceId ?? "-"}:${t.poolId}:${t.chainHopIndex}:${t.limitKind}:${t.hasResetAt ? 1 : 0}:${t.affinity ?? "-"}:${t.leaseHeld ? 1 : 0}`,
    )
    .join("|");
  return `${state.stickyThread ? 1 : 0}#${cd}#${inf}#${ts}`;
}

function buildPoolModelSpec(stickyThread: boolean) {
  let observedNonStickyDivergence = false;
  let observedUndefinedResetSwitch = false;
  let observedQuiescentStates = 0;

  const initialThread = (): PoolThreadState => ({
    phase: "idle",
    instanceId: null,
    poolId: "pool-primary",
    chainHopIndex: 0,
    limitKind: "none",
    hasResetAt: false,
    affinity: "acc-a",
    leaseHeld: false,
  });

  const spec: StateMachineSpec<PoolModelState> = {
    name: `PoolFailoverModel(sticky=${stickyThread})`,
    maxStates: 40_000,
    initialStates: [
      {
        stickyThread,
        cooldowns: {
          "acc-a": "none",
          "acc-b": "none",
          "acc-c": "none",
          "acc-disabled": "none",
        },
        inFlight: {
          "acc-a": 0,
          "acc-b": 0,
          "acc-c": 0,
          "acc-disabled": 0,
        },
        threads: [initialThread(), initialThread()],
      },
    ],
    keyOf: poolModelKey,
    nextTransitions: (state) => {
      const transitions: Array<Transition<PoolModelState>> = [];

      // Per-thread actions
      for (const index of [0, 1] as const) {
        const thread = state.threads[index];

        // 1. select
        if (thread.phase === "idle") {
          const picked = selectAccountInPool(state, thread.poolId, thread.affinity);
          if (picked !== null) {
            if (!state.stickyThread && thread.affinity !== null && picked !== thread.affinity) {
              observedNonStickyDivergence = true;
            }
            transitions.push({
              action: `select(t${index}->${picked})`,
              next: {
                ...state,
                threads: replaceThread(state.threads, index, {
                  ...thread,
                  phase: "selected",
                  instanceId: picked,
                  limitKind: "none",
                }),
              },
            });
          }
        }

        // 2. acquire
        if (thread.phase === "selected" && thread.instanceId !== null) {
          const account = thread.instanceId;
          transitions.push({
            action: `acquire(t${index}@${account})`,
            next: {
              ...state,
              inFlight: adjustInFlight(state.inFlight, account, 1),
              threads: replaceThread(state.threads, index, {
                ...thread,
                phase: "running",
                leaseHeld: true,
              }),
            },
          });
        }

        // 3. rpm_limit / 4. quota_limit / 5. complete / 9. ttl_expire
        if (thread.phase === "running" && thread.instanceId !== null && thread.leaseHeld) {
          const account = thread.instanceId;
          const releasedInFlight = adjustInFlight(state.inFlight, account, -1);

          for (const hasResetAt of [false, true] as const) {
            transitions.push({
              action: `rpm_limit(t${index}@${account},reset=${hasResetAt})`,
              next: {
                ...state,
                cooldowns: { ...state.cooldowns, [account]: "rpm" },
                inFlight: releasedInFlight,
                threads: replaceThread(state.threads, index, {
                  ...thread,
                  phase: "limited",
                  limitKind: "rpm",
                  hasResetAt,
                  leaseHeld: false,
                }),
              },
            });

            transitions.push({
              action: `quota_limit(t${index}@${account},reset=${hasResetAt})`,
              next: {
                ...state,
                cooldowns: { ...state.cooldowns, [account]: "quota" },
                inFlight: releasedInFlight,
                threads: replaceThread(state.threads, index, {
                  ...thread,
                  phase: "limited",
                  limitKind: "quota",
                  hasResetAt,
                  leaseHeld: false,
                }),
              },
            });
          }

          transitions.push({
            action: `complete(t${index}@${account})`,
            next: {
              ...state,
              inFlight: releasedInFlight,
              threads: replaceThread(state.threads, index, {
                ...thread,
                phase: "completed",
                affinity: account,
                leaseHeld: false,
              }),
            },
          });

          transitions.push({
            action: `ttl_expire(t${index}@${account})`,
            next: {
              ...state,
              inFlight: releasedInFlight,
              threads: replaceThread(state.threads, index, {
                ...thread,
                phase: "cancelled",
                instanceId: null,
                limitKind: "none",
                hasResetAt: false,
                affinity: null,
                leaseHeld: false,
              }),
            },
          });
        }

        // 6. cancel (from selected, running, or limited)
        if (
          thread.phase === "selected" ||
          thread.phase === "running" ||
          thread.phase === "limited"
        ) {
          const nextInFlight =
            thread.leaseHeld && thread.instanceId !== null
              ? adjustInFlight(state.inFlight, thread.instanceId, -1)
              : state.inFlight;
          transitions.push({
            action: `cancel(t${index})`,
            next: {
              ...state,
              inFlight: nextInFlight,
              threads: replaceThread(state.threads, index, {
                ...thread,
                phase: "cancelled",
                instanceId: null,
                limitKind: "none",
                hasResetAt: false,
                affinity: null,
                leaseHeld: false,
              }),
            },
          });
        }

        // 7. failover_switch (directly invokes production decidePoolFailover & failoverChainCandidateIndexes)
        if (thread.phase === "limited" && thread.instanceId !== null) {
          const currentAccount = thread.instanceId;
          const currentInstanceId = ACCOUNT_IDS[currentAccount];
          const currentPoolProviderId = POOL_PROVIDER_IDS[thread.poolId];

          const inPoolCandidate = selectAccountInPool(
            state,
            thread.poolId,
            thread.affinity,
            currentAccount,
          );
          const poolResolution: PoolFailoverResolution =
            inPoolCandidate !== null
              ? { type: "resolved", instanceId: ACCOUNT_IDS[inPoolCandidate] }
              : { type: "exhausted", nextAvailableAtMs: 30_000 };

          const candidateIndexes = failoverChainCandidateIndexes({
            hops: FAILOVER_CHAIN_HOPS,
            currentHopIndex: thread.chainHopIndex,
            currentInstanceId,
          });

          const seenTargets = new Set<string>();
          for (const hopIdx of candidateIndexes) {
            invariant(
              hopIdx > thread.chainHopIndex,
              `failoverChainCandidateIndexes must only move forward (${hopIdx} <= ${thread.chainHopIndex})`,
            );
            const hop = FAILOVER_CHAIN_HOPS[hopIdx]!;
            invariant(
              hop.instanceId !== currentInstanceId,
              "candidate hop must not point back to the just-limited account",
            );
            const target =
              hop.poolId !== undefined ? `pool:${hop.poolId}` : `inst:${hop.instanceId}`;
            invariant(!seenTargets.has(target), `duplicate candidate hop target ${target}`);
            seenTargets.add(target);
          }

          const hopResolutions: Array<ProviderFailoverChainHopResolution> = candidateIndexes.map(
            (hopIndex): ProviderFailoverChainHopResolution => {
              const hop = FAILOVER_CHAIN_HOPS[hopIndex]!;
              if (hop.poolId !== undefined) {
                const targetPool = poolKeyFromId(hop.poolId);
                const picked = selectAccountInPool(state, targetPool, null, currentAccount);
                if (picked !== null) {
                  return {
                    type: "resolved",
                    hopIndex,
                    instanceId: ACCOUNT_IDS[picked],
                    driver: ACCOUNT_DRIVER[picked],
                    model:
                      hop.model ??
                      (ACCOUNT_DRIVER[picked] === CODEX_DRIVER ? "gpt-5" : "claude-sonnet"),
                    poolId: hop.poolId,
                  };
                }
                return { type: "unavailable", hopIndex, nextAvailableAtMs: 45_000 };
              }
              if (hop.instanceId !== undefined) {
                const key = accountKeyFromId(hop.instanceId);
                if (key !== currentAccount && isAccountAvailable(state, key)) {
                  return {
                    type: "resolved",
                    hopIndex,
                    instanceId: hop.instanceId,
                    driver: ACCOUNT_DRIVER[key],
                    model:
                      hop.model ??
                      (ACCOUNT_DRIVER[key] === CODEX_DRIVER ? "gpt-5" : "claude-sonnet"),
                  };
                }
              }
              return { type: "unavailable", hopIndex, nextAvailableAtMs: 45_000 };
            },
          );

          const currentSelection: ModelSelection = {
            instanceId: currentInstanceId,
            model: thread.poolId === "pool-primary" ? "gpt-5" : "claude-sonnet",
            poolId: currentPoolProviderId,
            chainId: CHAIN_ID,
            chainHopIndex: thread.chainHopIndex,
          };

          const decision = decidePoolFailover({
            failureClass: "usage_limit",
            modelSelection: currentSelection,
            poolId: currentPoolProviderId,
            autoFailover: true,
            currentInstanceId,
            providerResetAtMs: thread.hasResetAt ? 60_000 : undefined,
            resolution: poolResolution,
            continuationKeyMatches: true,
            chain: {
              chainId: CHAIN_ID,
              enabled: true,
              currentHopIndex: thread.chainHopIndex,
              hops: FAILOVER_CHAIN_HOPS,
              resolutions: hopResolutions,
            },
          });

          const hasAlternative =
            inPoolCandidate !== null || hopResolutions.some((res) => res.type === "resolved");

          if (!thread.hasResetAt && hasAlternative) {
            invariant(
              decision.type === "switch",
              "providerResetAtMs=undefined must still switch when an alternative account/hop exists",
            );
            observedUndefinedResetSwitch = true;
          }

          if (decision.type === "switch") {
            const nextAccount = accountKeyFromId(decision.targetModelSelection.instanceId);
            const nextPool = poolKeyFromId(decision.targetModelSelection.poolId);
            const nextHopIndex =
              decision.targetModelSelection.chainHopIndex ?? thread.chainHopIndex;

            invariant(
              isAccountAvailable(state, nextAccount),
              `failover_switch selected unavailable account ${nextAccount}`,
            );

            invariant(
              nextHopIndex >= thread.chainHopIndex,
              `chainHopIndex regressed (${nextHopIndex} < ${thread.chainHopIndex})`,
            );
            if (nextPool !== thread.poolId) {
              invariant(
                nextHopIndex > thread.chainHopIndex,
                `cross-pool switch must strictly advance chainHopIndex (${nextHopIndex} <= ${thread.chainHopIndex})`,
              );
            }

            transitions.push({
              action: `failover_switch(t${index}:${currentAccount}->${nextAccount}@hop${nextHopIndex})`,
              next: {
                ...state,
                threads: replaceThread(state.threads, index, {
                  ...thread,
                  phase: "selected",
                  instanceId: nextAccount,
                  poolId: nextPool,
                  chainHopIndex: nextHopIndex,
                  limitKind: "none",
                  hasResetAt: false,
                }),
              },
            });
          } else {
            invariant(
              !hasAlternative,
              `decidePoolFailover returned ${decision.type} despite available alternative`,
            );
          }
        }
      }

      // 8. cooldown_expire (account-level)
      for (const account of ACTIVE_ACCOUNT_KEYS) {
        if (state.cooldowns[account] !== "none") {
          transitions.push({
            action: `cooldown_expire(${account})`,
            next: {
              ...state,
              cooldowns: { ...state.cooldowns, [account]: "none" },
            },
          });
        }
      }

      return transitions;
    },
    checkInvariants: (state, step) => {
      invariant(state.inFlight["acc-disabled"] === 0, "disabled account held an in-flight lease");
      for (const thread of state.threads) {
        invariant(
          thread.instanceId !== "acc-disabled",
          "disabled account must never be assigned to a thread",
        );
      }
      if (step !== undefined && step.action.startsWith("select(")) {
        for (const index of [0, 1] as const) {
          const prevT = step.prev.threads[index];
          const nextT = state.threads[index];
          if (prevT.phase === "idle" && nextT.phase === "selected" && nextT.instanceId !== null) {
            invariant(
              isAccountAvailable(step.prev, nextT.instanceId),
              `select picked cooling/disabled account ${nextT.instanceId}`,
            );
            if (!state.stickyThread && prevT.affinity === nextT.instanceId) {
              const lowerLoadPeer = POOL_MEMBERS[prevT.poolId].find(
                (peer) =>
                  peer !== nextT.instanceId &&
                  isAccountAvailable(step.prev, peer) &&
                  step.prev.inFlight[peer] < step.prev.inFlight[nextT.instanceId!],
              );
              invariant(
                lowerLoadPeer === undefined,
                `stickyThread=false stuck to affinity ${nextT.instanceId} despite lower-load peer ${lowerLoadPeer}`,
              );
            }
          }
        }
      }

      let totalInFlight = 0;
      for (const account of ALL_ACCOUNT_KEYS) {
        let expected = 0;
        for (const thread of state.threads) {
          if (thread.leaseHeld && thread.instanceId === account) expected += 1;
        }
        invariant(
          state.inFlight[account] === expected,
          `inFlight drift for ${account}: actual=${state.inFlight[account]} expected=${expected}`,
        );
        totalInFlight += state.inFlight[account];
      }

      if (
        (state.threads[0].phase === "completed" || state.threads[0].phase === "cancelled") &&
        (state.threads[1].phase === "completed" || state.threads[1].phase === "cancelled")
      ) {
        observedQuiescentStates += 1;
        invariant(
          totalInFlight === 0,
          `quiescent state leaked in_flight leases (${totalInFlight})`,
        );
      }

      if (step !== undefined) {
        for (const index of [0, 1] as const) {
          invariant(
            state.threads[index].chainHopIndex >= step.prev.threads[index].chainHopIndex,
            `chainHopIndex regressed on thread t${index}`,
          );
        }
      }
    },
  };

  return {
    spec,
    getMetrics: () => ({
      observedNonStickyDivergence,
      observedUndefinedResetSwitch,
      observedQuiescentStates,
    }),
  };
}

type WorkerOutput = "none" | "diff" | "unchanged";
type ReviewPhase = "idle" | "awaiting_verdict" | "needs_correction" | "approved" | "blocked";
type IntegrationOutcome = "none" | "merged" | "unchanged_done" | "blocked" | "cancelled";

interface SwarmWorkerState {
  readonly id: "w1" | "w2" | "w3";
  readonly status: SwarmJobStatus;
  readonly promptDropped: boolean;
  readonly restartedOnce: boolean;
  readonly output: WorkerOutput;
}

interface SwarmRecoveryState {
  readonly reviewEnabled: boolean;
  readonly workers: readonly [SwarmWorkerState, SwarmWorkerState, SwarmWorkerState];
  readonly cancelled: boolean;
  readonly reviewRound: 0 | 1 | 2;
  readonly reviewState: ReviewPhase;
  readonly candidateFingerprint: string | null;
  readonly reviewedFingerprint: string | null;
  readonly integrationStatus: IntegrationOutcome;
  readonly commitCount: number;
}

const SWARM_BASE_REF = "base1";
const UNCHANGED_FINGERPRINT = `unchanged:${SWARM_BASE_REF}`;

const SWARM_PLAN = buildSwarmPlan({
  concurrency: 2,
  jobs: [
    {
      id: "w1",
      instruction: "Implement module A",
      paths: ["src/a.ts"],
      acceptanceCriteria: ["passes tests"],
    },
    {
      id: "w2",
      instruction: "Implement module B",
      paths: ["src/b.ts"],
      acceptanceCriteria: ["passes tests"],
    },
    {
      id: "w3",
      instruction: "Wire module C after A",
      paths: ["src/c.ts"],
      acceptanceCriteria: ["passes integration"],
      dependsOn: ["w1"],
    },
  ],
});

function workerStatusesOf(
  workers: readonly [SwarmWorkerState, SwarmWorkerState, SwarmWorkerState],
): SwarmJobStatuses {
  return {
    [workers[0].id]: workers[0].status,
    [workers[1].id]: workers[1].status,
    [workers[2].id]: workers[2].status,
  };
}

function replaceWorker(
  workers: readonly [SwarmWorkerState, SwarmWorkerState, SwarmWorkerState],
  index: 0 | 1 | 2,
  nextWorker: SwarmWorkerState,
): readonly [SwarmWorkerState, SwarmWorkerState, SwarmWorkerState] {
  if (index === 0) return [nextWorker, workers[1], workers[2]];
  if (index === 1) return [workers[0], nextWorker, workers[2]];
  return [workers[0], workers[1], nextWorker];
}

function computeCandidateFingerprint(
  workers: readonly [SwarmWorkerState, SwarmWorkerState, SwarmWorkerState],
  round: number,
): string {
  const hasDiff = workers.some((worker) => worker.output === "diff");
  if (!hasDiff) return UNCHANGED_FINGERPRINT;
  return `diff:${SWARM_BASE_REF}:tree${round}`;
}

function swarmModelKey(state: SwarmRecoveryState): string {
  const ws = state.workers
    .map((w) => `${w.status}:${w.promptDropped ? 1 : 0}:${w.restartedOnce ? 1 : 0}:${w.output}`)
    .join("|");
  return `${state.reviewEnabled ? 1 : 0}#${ws}#c=${state.cancelled ? 1 : 0}#r=${state.reviewRound}:${state.reviewState}#cand=${state.candidateFingerprint ?? "-"}#rev=${state.reviewedFingerprint ?? "-"}#int=${state.integrationStatus}#cc=${state.commitCount}`;
}

function buildSwarmModelSpec(reviewEnabled: boolean) {
  let observedUnchangedApproved = 0;
  let observedTwoRoundBlocked = 0;
  let observedReinjectedCompletion = 0;

  const initialWorker = (id: "w1" | "w2" | "w3"): SwarmWorkerState => ({
    id,
    status: "pending",
    promptDropped: false,
    restartedOnce: false,
    output: "none",
  });

  const spec: StateMachineSpec<SwarmRecoveryState> = {
    name: `SwarmRecoveryModel(review=${reviewEnabled})`,
    maxStates: 40_000,
    initialStates: [
      {
        reviewEnabled,
        workers: [initialWorker("w1"), initialWorker("w2"), initialWorker("w3")],
        cancelled: false,
        reviewRound: 0,
        reviewState: "idle",
        candidateFingerprint: null,
        reviewedFingerprint: null,
        integrationStatus: "none",
        commitCount: 0,
      },
    ],
    keyOf: swarmModelKey,
    nextTransitions: (state) => {
      const transitions: Array<Transition<SwarmRecoveryState>> = [];
      const terminal = state.integrationStatus !== "none";

      if (terminal) {
        return transitions;
      }

      // 1. worker_start (directly invokes production selectReadyWave)
      const readyWave = selectReadyWave({
        plan: SWARM_PLAN,
        statuses: workerStatusesOf(state.workers),
        gates: { cancelled: state.cancelled },
      });
      if (state.cancelled) {
        invariant(readyWave.jobs.length === 0, "cancelled swarm returned ready jobs");
        invariant(
          readyWave.gateBlocks.includes("cancelled"),
          "cancelled swarm missing cancelled gateBlock",
        );
      }
      for (const job of readyWave.jobs) {
        const index = job.id === "w1" ? 0 : job.id === "w2" ? 1 : 2;
        const worker = state.workers[index];
        transitions.push({
          action: `worker_start(${worker.id})`,
          next: {
            ...state,
            workers: replaceWorker(state.workers, index, {
              ...worker,
              status: "running",
            }),
          },
        });
      }

      // Per-worker running transitions: crash_restart, reinject_prompt, produce_diff, produce_unchanged
      for (const index of [0, 1, 2] as const) {
        const worker = state.workers[index];
        if (worker.status !== "running") continue;

        // 2. crash_restart(nativeTurnKept: true | false)
        if (!worker.restartedOnce && !worker.promptDropped) {
          transitions.push({
            action: `crash_restart(${worker.id},nativeTurnKept=true)`,
            next: {
              ...state,
              workers: replaceWorker(state.workers, index, {
                ...worker,
                restartedOnce: true,
                promptDropped: false,
              }),
            },
          });

          transitions.push({
            action: `crash_restart(${worker.id},nativeTurnKept=false)`,
            next: {
              ...state,
              workers: replaceWorker(state.workers, index, {
                ...worker,
                restartedOnce: true,
                promptDropped: true,
              }),
            },
          });
        }

        // 3. reinject_prompt (recovers promptDropped=true)
        if (worker.promptDropped) {
          transitions.push({
            action: `reinject_prompt(${worker.id})`,
            next: {
              ...state,
              workers: replaceWorker(state.workers, index, {
                ...worker,
                promptDropped: false,
              }),
            },
          });
          // Cannot complete until prompt is reinjected.
          continue;
        }

        // 4. produce_diff | produce_unchanged
        for (const output of ["diff", "unchanged"] as const) {
          const nextWorkers = replaceWorker(state.workers, index, {
            ...worker,
            status: "completed",
            output,
          });
          const allDone = nextWorkers.every((w) => w.status === "completed");
          if (worker.restartedOnce) {
            observedReinjectedCompletion += 1;
          }
          if (!allDone) {
            transitions.push({
              action:
                output === "diff"
                  ? `produce_diff(${worker.id})`
                  : `produce_unchanged(${worker.id})`,
              next: {
                ...state,
                workers: nextWorkers,
              },
            });
          } else {
            const nextRound = (state.reviewRound + 1) as 1 | 2;
            const candidateFingerprint = computeCandidateFingerprint(nextWorkers, nextRound);
            transitions.push({
              action:
                output === "diff"
                  ? `produce_diff(${worker.id})`
                  : `produce_unchanged(${worker.id})`,
              next: {
                ...state,
                workers: nextWorkers,
                candidateFingerprint,
                ...(state.reviewEnabled
                  ? {
                      reviewRound: nextRound,
                      reviewState: "awaiting_verdict" as const,
                    }
                  : {}),
              },
            });
          }
        }
      }

      // 5. review_approve / 6. review_reject
      if (state.reviewEnabled && state.reviewState === "awaiting_verdict" && !state.cancelled) {
        transitions.push({
          action: `review_approve(round=${state.reviewRound})`,
          next: {
            ...state,
            reviewState: "approved",
            reviewedFingerprint: state.candidateFingerprint,
          },
        });

        if (state.reviewRound === 1) {
          transitions.push({
            action: "review_reject(round=1)",
            next: {
              ...state,
              reviewState: "needs_correction",
              reviewedFingerprint: null,
            },
          });
        } else {
          // Round 2 rejection must terminate as blocked (no 3rd review round allowed).
          observedTwoRoundBlocked += 1;
          transitions.push({
            action: "review_reject(round=2)",
            next: {
              ...state,
              reviewState: "blocked",
              reviewedFingerprint: null,
              integrationStatus: "blocked",
            },
          });
        }
      }

      // 7. correct_worker (only after round 1 rejection; models repairJobs subsets)
      if (
        state.reviewEnabled &&
        state.reviewState === "needs_correction" &&
        state.reviewRound === 1 &&
        !state.cancelled
      ) {
        const repairTargets: ReadonlyArray<readonly [string, ReadonlyArray<0 | 1 | 2>]> = [
          ["w1", [0]],
          ["w3", [2]],
          ["w1+w3", [0, 2]],
        ];
        for (const [label, indexes] of repairTargets) {
          let nextWorkers = state.workers;
          for (const idx of indexes) {
            nextWorkers = replaceWorker(nextWorkers, idx, {
              ...nextWorkers[idx],
              status: "running",
              output: "none",
              promptDropped: false,
              restartedOnce: false,
            });
          }
          transitions.push({
            action: `correct_worker(${label})`,
            next: {
              ...state,
              workers: nextWorkers,
              reviewState: "idle",
              candidateFingerprint: null,
              reviewedFingerprint: null,
            },
          });
        }
      }

      // 8. user_cancel (allowed at any pre-integration point)
      if (!state.cancelled) {
        transitions.push({
          action: "user_cancel",
          next: {
            ...state,
            cancelled: true,
            workers: [
              state.workers[0].status === "completed"
                ? state.workers[0]
                : { ...state.workers[0], status: "cancelled", promptDropped: false },
              state.workers[1].status === "completed"
                ? state.workers[1]
                : { ...state.workers[1], status: "cancelled", promptDropped: false },
              state.workers[2].status === "completed"
                ? state.workers[2]
                : { ...state.workers[2], status: "cancelled", promptDropped: false },
            ],
            integrationStatus: "cancelled",
          },
        });
      }

      // 9. integrate_commit
      const allCompleted = state.workers.every((w) => w.status === "completed");
      const reviewGateSatisfied =
        !state.reviewEnabled ||
        (state.reviewState === "approved" &&
          state.reviewedFingerprint !== null &&
          state.reviewedFingerprint === state.candidateFingerprint);

      if (
        allCompleted &&
        !state.cancelled &&
        state.candidateFingerprint !== null &&
        reviewGateSatisfied
      ) {
        if (state.candidateFingerprint === UNCHANGED_FINGERPRINT) {
          if (state.reviewEnabled) {
            observedUnchangedApproved += 1;
          }
          transitions.push({
            action: "integrate_commit(unchanged)",
            next: {
              ...state,
              integrationStatus: "unchanged_done",
            },
          });
        } else {
          transitions.push({
            action: "integrate_commit(diff)",
            next: {
              ...state,
              integrationStatus: "merged",
              commitCount: state.commitCount + 1,
            },
          });
        }
      }

      return transitions;
    },
    checkInvariants: (state, step) => {
      if (state.reviewEnabled) {
        if (state.integrationStatus === "unchanged_done") {
          invariant(state.reviewState === "approved", "unchanged integration without approval");
          invariant(
            state.reviewedFingerprint === UNCHANGED_FINGERPRINT,
            "unchanged integration completed without independent unchanged:<base> approval",
          );
        }
        if (state.integrationStatus === "merged") {
          invariant(state.reviewState === "approved", "merged diff without approval");
          invariant(
            state.reviewedFingerprint === state.candidateFingerprint,
            "merged diff fingerprint differs from reviewed fingerprint",
          );
        }
      }

      if (state.cancelled) {
        invariant(state.commitCount === 0, "cancelled swarm must never commit");
        invariant(state.integrationStatus !== "merged", "cancelled swarm merged");
        invariant(
          state.integrationStatus !== "unchanged_done",
          "cancelled swarm completed unchanged integration",
        );
      }

      invariant(state.commitCount <= 1, `duplicate integration commit (${state.commitCount})`);
      invariant(
        (state.commitCount === 1) === (state.integrationStatus === "merged"),
        "commitCount must match merged status",
      );

      for (const worker of state.workers) {
        if (worker.promptDropped) {
          invariant(
            worker.status === "running",
            `promptDropped worker ${worker.id} transitioned to ${worker.status} without reinjection`,
          );
          invariant(
            worker.output === "none",
            `promptDropped worker ${worker.id} produced output without reinjection`,
          );
        }
      }
      if (step !== undefined && step.action.startsWith("produce_")) {
        for (const index of [0, 1, 2] as const) {
          const prevW = step.prev.workers[index];
          const nextW = state.workers[index];
          if (prevW.status === "running" && nextW.status === "completed") {
            invariant(
              !prevW.promptDropped,
              `worker ${prevW.id} completed while promptDropped was still true`,
            );
          }
        }
      }

      // DAG dependency invariant from production buildSwarmPlan: initial worker_start(w3)
      // cannot fire until its dependency w1 has completed.
      if (step?.action === "worker_start(w3)") {
        invariant(
          step.prev.workers[0].status === "completed",
          "dependent worker w3 started before dependency w1 completed",
        );
      }

      invariant(state.reviewRound <= 2, `review loop exceeded 2 rounds (${state.reviewRound})`);
      if (step?.action === "review_reject(round=2)") {
        invariant(
          state.reviewState === "blocked",
          "round 2 rejection must set reviewState=blocked",
        );
        invariant(
          state.integrationStatus === "blocked",
          "round 2 rejection must set integrationStatus=blocked",
        );
      }
    },
  };

  return {
    spec,
    getMetrics: () => ({
      observedUnchangedApproved,
      observedTwoRoundBlocked,
      observedReinjectedCompletion,
    }),
  };
}

describe("ConcurrencyModelCheck (tla-ts exhaustive BFS)", () => {
  it("Model 1 (stickyThread=false): exhaustively verifies pool failover, in_flight conservation, non-sticky distribution, and cancellation", () => {
    const nonSticky = buildPoolModelSpec(false);
    const nonStickyReport = exploreStateSpace(nonSticky.spec);
    const nonStickyMetrics = nonSticky.getMetrics();

    assert.isFalse(nonStickyReport.truncated, "non-sticky BFS must exhaust entire state space");
    assert.isAbove(nonStickyReport.visitedStates, 1_000);
    assert.isTrue(
      nonStickyMetrics.observedNonStickyDivergence,
      "stickyThread=false must distribute away from prior affinity",
    );
    assert.isTrue(
      nonStickyMetrics.observedUndefinedResetSwitch,
      "undefined providerResetAtMs must still switch when an alternative exists",
    );
    assert.isAbove(nonStickyMetrics.observedQuiescentStates, 0);

    for (const prefix of [
      "select(",
      "acquire(",
      "rpm_limit(",
      "quota_limit(",
      "complete(",
      "cancel(",
      "failover_switch(",
      "cooldown_expire(",
      "ttl_expire(",
    ]) {
      assert.isTrue(
        [...nonStickyReport.actionsCovered].some((action) => action.startsWith(prefix)),
        `expected action family ${prefix} to be exercised in non-sticky BFS`,
      );
    }
  });

  it("Model 1 (stickyThread=true): exhaustively verifies sticky affinity, RPM/Quota failover chain monotonicity, and zero lease leaks", () => {
    const sticky = buildPoolModelSpec(true);
    const stickyReport = exploreStateSpace(sticky.spec);
    const stickyMetrics = sticky.getMetrics();

    assert.isFalse(stickyReport.truncated, "sticky BFS must exhaust entire state space");
    assert.isAbove(stickyReport.visitedStates, 1_000);
    assert.isTrue(stickyMetrics.observedUndefinedResetSwitch);
    assert.isAbove(stickyMetrics.observedQuiescentStates, 0);
  });

  it("Model 2: exhaustively verifies swarm restart recovery (nativeTurnKept), unchanged review gate, user cancel, and single integration commit", () => {
    const withReview = buildSwarmModelSpec(true);
    const reviewReport = exploreStateSpace(withReview.spec);
    const reviewMetrics = withReview.getMetrics();

    assert.isFalse(reviewReport.truncated, "review-ON swarm BFS must exhaust entire state space");
    assert.isAbove(reviewReport.visitedStates, 500);
    assert.isAbove(reviewMetrics.observedUnchangedApproved, 0);
    assert.isAbove(reviewMetrics.observedTwoRoundBlocked, 0);
    assert.isAbove(reviewMetrics.observedReinjectedCompletion, 0);

    for (const prefix of [
      "worker_start(",
      "crash_restart(",
      "reinject_prompt(",
      "produce_diff(",
      "produce_unchanged(",
      "review_approve(",
      "review_reject(",
      "correct_worker(",
      "user_cancel",
      "integrate_commit(",
    ]) {
      assert.isTrue(
        [...reviewReport.actionsCovered].some((action) => action.startsWith(prefix)),
        `expected action family ${prefix} to be exercised in swarm BFS`,
      );
    }

    const withoutReview = buildSwarmModelSpec(false);
    const noReviewReport = exploreStateSpace(withoutReview.spec);

    assert.isFalse(
      noReviewReport.truncated,
      "review-OFF swarm BFS must exhaust entire state space",
    );
    assert.isAbove(noReviewReport.visitedStates, 100);

    // Verify buildSwarmPlan itself enforces path-disjoint waves and rejects dependency cycles.
    const conflictingPlan = buildSwarmPlan({
      concurrency: 2,
      jobs: [
        {
          id: "j1",
          instruction: "Edit dir",
          paths: ["src/shared"],
          acceptanceCriteria: ["ok"],
        },
        {
          id: "j2",
          instruction: "Edit child file",
          paths: ["SRC/shared/util.ts"],
          acceptanceCriteria: ["ok"],
        },
      ],
    });
    assert.strictEqual(conflictingPlan.waves.length, 2);
    assert.throws(
      () =>
        buildSwarmPlan({
          concurrency: 2,
          jobs: [
            {
              id: "a",
              instruction: "A",
              paths: ["a.ts"],
              acceptanceCriteria: ["ok"],
              dependsOn: ["b"],
            },
            {
              id: "b",
              instruction: "B",
              paths: ["b.ts"],
              acceptanceCriteria: ["ok"],
              dependsOn: ["a"],
            },
          ],
        }),
      /cycle/i,
    );
  });
});
