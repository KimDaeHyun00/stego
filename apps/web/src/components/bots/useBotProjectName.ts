import type { EnvironmentId, ProjectId } from "@stego-dev/contracts";
import { useGT } from "gt-react";

import { useProjects } from "~/state/entities";

/** What a bot's project is called. The one behind a private workspace has no name of its own. */
export function useBotProjectName(environmentId: EnvironmentId | null): (id: ProjectId) => string {
  const gt = useGT();
  const projects = useProjects();
  return (id) => {
    const project = projects.find(
      (candidate) => candidate.environmentId === environmentId && candidate.id === id,
    );
    return project === undefined || project.isScratch === true
      ? gt`Personal workspace`
      : project.title;
  };
}
