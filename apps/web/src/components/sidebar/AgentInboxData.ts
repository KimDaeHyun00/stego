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
import { deriveProviderEntriesByEnvironment } from "~/providerInstances";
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
    if (snapshot === null) return [];
    const { bots, suggestions, tasks } = snapshot;
    return [{ environmentId, bots, suggestions, tasks }];
  });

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
    providers: deriveProviderEntriesByEnvironment(providersByEnvironment),
    environmentLabels,
    delegatedUnderParent,
  });
}
