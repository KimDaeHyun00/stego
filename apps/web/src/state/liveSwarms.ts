// The live swarms as everything outside their own pages sees them.
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, LiveSwarm, LiveSwarmId } from "@stego-dev/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import {
  isUnderWay,
  liveSwarmPhase,
  needsOwner,
  type LiveSwarmPhase,
} from "~/components/swarm/liveSwarm.logic";
import { serverEnvironment } from "./server";

/** The swarm of a bot that matters most now: one that waits for the owner, else one at work. */
export interface BotSwarmSignal {
  readonly swarmId: LiveSwarmId;
  readonly title: string;
  readonly phase: LiveSwarmPhase;
}

/** Newest first. Null until they are here, and for good on a server that has none to offer. */
export const environmentLiveSwarmsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get): ReadonlyArray<LiveSwarm> | null => {
    if (environmentId === null) return null;
    const config = get(serverEnvironment.configValueAtom(environmentId));
    if (config?.environment.capabilities.liveSwarms !== true) return null;
    return AsyncResult.getOrElse(
      get(serverEnvironment.liveSwarms({ environmentId, input: {} })),
      () => null,
    );
  }).pipe(Atom.withLabel("web-live-swarms:environment")),
);

export function botSwarmSignals(
  swarms: ReadonlyArray<LiveSwarm>,
): ReadonlyMap<string, BotSwarmSignal> {
  const signals = new Map<string, BotSwarmSignal>();
  for (const swarm of swarms) {
    const phase = liveSwarmPhase(swarm);
    if (!needsOwner(phase) && !isUnderWay(phase)) continue;
    const known = signals.get(swarm.botId);
    if (known !== undefined && (needsOwner(known.phase) || !needsOwner(phase))) continue;
    signals.set(swarm.botId, { swarmId: swarm.id, title: swarm.title, phase });
  }
  return signals;
}

// As text, because a busy swarm sends a new list many times a minute and these change with it only
// a few times in its life. What shows them renders just then.
const signalsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) =>
    JSON.stringify([...botSwarmSignals(get(environmentLiveSwarmsAtom(environmentId)) ?? [])]),
  ).pipe(Atom.withLabel("web-live-swarms:signals")),
);

/** By bot, for the lists and marks that show how each one stands. */
export function useBotSwarmSignals(
  environmentId: EnvironmentId | null,
): ReadonlyMap<string, BotSwarmSignal> {
  return new Map(
    JSON.parse(useAtomValue(signalsAtom(environmentId))) as ReadonlyArray<
      readonly [string, BotSwarmSignal]
    >,
  );
}

const swarmIdsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) =>
    JSON.stringify(
      (get(environmentLiveSwarmsAtom(environmentId)) ?? []).map(({ botId, id }) => [botId, id]),
    ),
  ).pipe(Atom.withLabel("web-live-swarms:ids")),
);

/** Whether a bot has ever led a live swarm that is still kept. */
export function useHasLiveSwarms(environmentId: EnvironmentId, botId: string): boolean {
  const ids = JSON.parse(useAtomValue(swarmIdsAtom(environmentId))) as ReadonlyArray<
    readonly [string, string]
  >;
  return ids.some(([owner]) => owner === botId);
}

/** False once the server's list is here and has no such swarm. */
export function useKeepsLiveSwarm(environmentId: EnvironmentId, swarmId: LiveSwarmId): boolean {
  return useAtomValue(
    environmentLiveSwarmsAtom(environmentId),
    (swarms) => swarms === null || swarms.some((swarm) => swarm.id === swarmId),
  );
}

/** Every live swarm of an environment, newest first, with every change in them. */
export function useEnvironmentLiveSwarms(environmentId: EnvironmentId): ReadonlyArray<LiveSwarm> {
  return useAtomValue(environmentLiveSwarmsAtom(environmentId)) ?? [];
}

/** The same for one bot. */
export function useBotLiveSwarms(
  environmentId: EnvironmentId,
  botId: string,
): ReadonlyArray<LiveSwarm> {
  return useEnvironmentLiveSwarms(environmentId).filter((swarm) => swarm.botId === botId);
}

export function useCanLeadLiveSwarms(environmentId: EnvironmentId): boolean {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return config?.environment.capabilities.liveSwarms === true;
}
