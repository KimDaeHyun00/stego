import type { EnvironmentId, ProjectId, WorkRule } from "@stego-dev/contracts";
import { useGT, useMessages } from "gt-react";

import { useProjects } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useWorkRecordSupported } from "../workRecord/useWorkRecordEnvironment";

export const NO_WORK_RULES: ReadonlyArray<WorkRule> = [];

/** The user's rules on one machine and what waits for their decision, live. */
export function useWorkRules(environmentId: EnvironmentId | null) {
  const supported = useWorkRecordSupported(environmentId);
  return useEnvironmentQuery(
    supported && environmentId !== null
      ? serverEnvironment.workRules({ environmentId, input: {} })
      : null,
    useMessages(),
  );
}

/** The projects a rule can hold in, and what each is called. */
export function useRuleProjects(environmentId: EnvironmentId) {
  const gt = useGT();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const nameOf = (projectId: ProjectId | null): string => {
    if (projectId === null) return gt`All my work`;
    const project = projects.find(({ id }) => id === projectId);
    if (project === undefined) return gt`Deleted project`;
    return project.isScratch === true ? gt`Personal workspace` : project.title;
  };
  return { projects: projects.filter(({ archivedAt }) => archivedAt == null), nameOf };
}
