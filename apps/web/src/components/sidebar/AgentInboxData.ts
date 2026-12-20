import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@stego-dev/contracts";
import { AsyncResult } from "effect/reactivity";

import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useDelegatedUnderParent, useProjects, useQuietThreadShells } from "~/state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironmentProviders,
  useEnvironments,
} from "~/state/environments";
import { deriveProviderInstanceEntries } from "~/providerInstances";
import { serverEnvironment } from "~/state/server";

import { buildAgentInboxGroups, type AgentInboxGroups } from "./AgentInbox.logic";

const botSnapshotsAtom = environmentAtomList("web-agent-inbox-bots", (environmentId) =>
  serverEnvironment.botsLive({ environmentId, input: {} }),
);

export function useAgentInboxGroups(): AgentInboxGroups {
  const threads = useQuietThreadShells();
  const delegatedUnderParent = useDelegatedUnderParent();
  const projects = useProjects();
  const connectedEnvironmentIds = useConnectedEnvironmentIds();
  const providersByEnvironment = useEnvironmentProviders();
  const { environments } = useEnvironments();
  const snapshotResults = useAtomValue(
    botSnapshotsAtom(environmentIdsKey(connectedEnvironmentIds)),
  );

  const botSnapshots = connectedEnvironmentIds.flatMap((environmentId, index) => {
    const result = snapshotResults[index];
    if (result === undefined) return [];
    const snapshot = AsyncResult.getOrElse(result, () => null);
    return snapshot === null ? [] : [{ environmentId, bots: snapshot.bots, tasks: snapshot.tasks }];
  });

  const providerNames = new Map<EnvironmentId, ReadonlyMap<string, string>>();
  for (const [environmentId, providers] of providersByEnvironment) {
    providerNames.set(
      environmentId,
      new Map(
        deriveProviderInstanceEntries(providers).map((entry): readonly [string, string] => [
          entry.instanceId,
          entry.displayName,
        ]),
      ),
    );
  }

  const environmentLabels = new Map<EnvironmentId, string>();
  if (environments.length > 1) {
    for (const environment of environments) {
      environmentLabels.set(
        environment.environmentId,
        environment.label || environment.environmentId,
      );
    }
  }

  return buildAgentInboxGroups({
    threads,
    projects,
    botSnapshots,
    providerNames,
    environmentLabels,
    delegatedUnderParent,
  });
}
