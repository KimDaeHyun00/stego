import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProviderInstanceId, ServerProvider } from "@stego-dev/contracts";
import {
  isProviderWorkspaceSnapshotScanning,
  resolveProviderSkillsForCwd,
} from "@stego-dev/client-runtime/providerSkills";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { providerWorkspaceSnapshotRefresh } from "~/components/chat/useProviderWorkspaceSnapshotRefresh";
import { sortScopedProjectsForSidebar } from "~/components/Sidebar.logic";
import { useShownThreadRouteTarget } from "~/hooks/useShownThreadRouteTarget";
import { useProjects, useQuietThreadShell, useQuietThreadShells } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";

/** Reading starts the agent's own program, so a list of ten agents does not start ten at once. */
const READS_AT_ONCE = 2;

type SkillRead = "reading" | "read" | "failed";

interface SkillReadsTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
}

/** Reads every agent's skills while mounted, a few at a time, and says how each one stands. */
const skillReads = Atom.family(({ environmentId, cwd, instanceIds }: SkillReadsTarget) =>
  Atom.make((get): ReadonlyMap<ProviderInstanceId, SkillRead> => {
    const reads = new Map<ProviderInstanceId, SkillRead>();
    let running = 0;
    for (const instanceId of instanceIds) {
      // One that waits for its turn is not asked yet, which is what starts it.
      if (running === READS_AT_ONCE) {
        reads.set(instanceId, "reading");
        continue;
      }
      const state = get(providerWorkspaceSnapshotRefresh({ environmentId, instanceId, cwd }));
      const scanning = isProviderWorkspaceSnapshotScanning(state);
      if (scanning) running += 1;
      reads.set(instanceId, scanning ? "reading" : state.hadSnapshot ? "read" : "failed");
    }
    return reads;
  }).pipe(Atom.withLabel(`marketplace:skill-reads:${environmentId}:${cwd}`)),
);

const noSkillReads = Atom.make<ReadonlyMap<ProviderInstanceId, SkillRead>>(new Map()).pipe(
  Atom.withLabel("marketplace:skill-reads:none"),
);

/**
 * Where skills are looked for: the project of the thread behind the window, or the one worked in
 * last. An agent finds a project's own skills only from inside it.
 */
function useSkillFolder(environmentId: EnvironmentId) {
  const { shownTarget } = useShownThreadRouteTarget();
  const shownThread = useQuietThreadShell(
    shownTarget?.kind === "server" ? shownTarget.threadRef : null,
  );
  const threads = useQuietThreadShells();
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId &&
      project.isScratch !== true &&
      project.archivedAt == null,
  );
  const serverCwd = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.cwd;
  const project =
    projects.find(
      (candidate) =>
        shownThread?.environmentId === environmentId && candidate.id === shownThread.projectId,
    ) ?? sortScopedProjectsForSidebar(projects, threads, "updated_at")[0];
  return { cwd: project?.workspaceRoot ?? serverCwd ?? null, project: project?.title ?? null };
}

/**
 * The agents with the skills they have in the folder worked in. What an agent offers is read when
 * `wanted` first asks for it: the environment only sends what stands for a list, not the list.
 */
export function useMarketplaceSkills({
  environmentId,
  providers,
  wanted,
}: {
  readonly environmentId: EnvironmentId;
  readonly providers: ReadonlyArray<ServerProvider> | null;
  readonly wanted: boolean;
}) {
  const { cwd, project } = useSkillFolder(environmentId);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const canRead = useAtomValue(serverEnvironment.refreshProviders.permissionAtom(environmentId));
  const [retrying, setRetrying] = useState(false);
  const unsent = (providers ?? []).filter(
    (provider) => provider.enabled && provider.installed && provider.catalogDigest !== undefined,
  );
  const reads = useAtomValue(
    wanted && canRead && cwd !== null && unsent.length > 0
      ? skillReads({
          environmentId,
          cwd,
          instanceIds: unsent.map((provider) => provider.instanceId),
        })
      : noSkillReads,
  );
  const withSkills =
    providers?.map((provider) => {
      const skills = resolveProviderSkillsForCwd(provider, cwd);
      return skills === provider.skills ? provider : { ...provider, skills };
    }) ?? null;
  // An agent that could not be asked again may still have told its skills before.
  const failed = (withSkills ?? []).filter(
    (provider) => reads.get(provider.instanceId) === "failed" && provider.skills.length === 0,
  );
  return {
    providers: withSkills,
    project,
    reading: retrying || [...reads.values()].includes("reading"),
    failed,
    retry: async () => {
      if (cwd === null) return;
      setRetrying(true);
      await Promise.all(
        failed.map(({ instanceId }) =>
          refresh({ environmentId, input: { instanceId, cwd, fresh: true } }),
        ),
      );
      setRetrying(false);
    },
  };
}

export type MarketplaceSkillsReport = ReturnType<typeof useMarketplaceSkills>;
