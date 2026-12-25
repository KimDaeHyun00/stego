import { useAtomValue } from "@effect/atom-react";
import { ProjectId, type Bot, type EnvironmentId, type ModelSelection } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { FolderIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { useProjects, useQuietThreadShells } from "~/state/entities";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";
import { ComposerSelectControl } from "../chat/ComposerControl";
import { sortScopedProjectsForSidebar } from "../Sidebar.logic";
import { StartTruncatedPath } from "../StartTruncatedPath";
import { Select, SelectItem, SelectPopup, SelectValue } from "../ui/select";
import { BotModelPicker } from "./BotModelPicker";

/** Select value for the bot's private workspace, which is no registered project. */
const SCRATCH_WORKSPACE = "personal-workspace";

export type NewBotWorkspace = ReturnType<typeof useNewBotWorkspace>;

/** Where a new bot works and on which model. Everything a dialog makes at once shares it. */
export function useNewBotWorkspace({
  environmentId,
  existingBots,
  needsProject,
  everywhere,
  template,
  startsIn,
}: {
  readonly environmentId: EnvironmentId;
  readonly existingBots: ReadonlyArray<Bot>;
  /** The private workspace would leave the bot without anything to read, so it is no default. */
  readonly needsProject: boolean;
  /** It leads all projects and works in none, so there is nothing to choose but its model. */
  readonly everywhere: boolean;
  readonly template: Bot | undefined;
  /** What is picked at first; null is the private workspace. */
  readonly startsIn: ProjectId | null | undefined;
}) {
  const allProjects = useProjects();
  const threads = useQuietThreadShells();
  const projects = allProjects
    .filter(
      (project) =>
        project.environmentId === environmentId &&
        project.isScratch !== true &&
        project.archivedAt == null,
    )
    .toSorted((a, b) => a.title.localeCompare(b.title));
  const scratchAvailable =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.scratchWorkspaceRoot !==
    undefined;
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const [picked, setPicked] = useState<string | null>(
    startsIn === undefined ? null : (startsIn ?? SCRATCH_WORKSPACE),
  );
  // Null rides the project and environment defaults at dispatch: the zero-config path.
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(
    template?.modelSelection ?? null,
  );

  // A bot joins the others. The first one goes where its owner worked last.
  const recentProject = sortScopedProjectsForSidebar(projects, threads, "updated_at")[0];
  const latestBot = existingBots
    .filter(
      (bot) =>
        bot.archivedAt === null && projects.some((candidate) => candidate.id === bot.projectId),
    )
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  const fallback =
    scratchAvailable && !needsProject
      ? SCRATCH_WORKSPACE
      : (latestBot?.projectId ?? recentProject?.id ?? null);
  const value = everywhere ? SCRATCH_WORKSPACE : (picked ?? fallback);
  const project = projects.find((candidate) => candidate.id === value) ?? null;
  const missing = value === SCRATCH_WORKSPACE ? !scratchAvailable : project === null;
  // The private workspace is the scratch project in disguise.
  const scratchProjectId =
    allProjects.find(
      (candidate) => candidate.environmentId === environmentId && candidate.isScratch === true,
    )?.id ?? null;
  const projectId = missing ? null : (project?.id ?? scratchProjectId);
  const instanceEntries = providerInstanceEntriesFor(providers, settings, project?.id ?? null);

  return {
    everywhere,
    value: missing ? null : value,
    project,
    projects,
    scratchAvailable,
    missing,
    /** The project its bots belong to; null before the private workspace was ever used. */
    projectId,
    /** A copy in the same workspace would be a second bot over the same files. */
    copiesInPlace: template !== undefined && projectId === template.projectId,
    hasModel: (modelSelection?.instanceId ?? instanceEntries[0]?.instanceId) !== undefined,
    modelSelection,
    setModelSelection,
    pick: (next: string) => {
      setPicked(next);
      if (modelSelection === null) return;
      // A target tied to the accounts of the workspace before must not follow the bot into one
      // where that account does not exist.
      const entries = providerInstanceEntriesFor(
        providers,
        settings,
        next === SCRATCH_WORKSPACE ? null : ProjectId.make(next),
      );
      if (!entries.some((entry) => entry.instanceId === modelSelection.instanceId)) {
        setModelSelection(null);
      }
    },
  };
}

/** The choices under a prompt box: where, and on what. */
export function NewBotWorkspaceControls({
  environmentId,
  workspace,
}: {
  readonly environmentId: EnvironmentId;
  readonly workspace: NewBotWorkspace;
}) {
  const gt = useGT();
  return (
    <>
      {workspace.everywhere ? null : (
        <Select
          value={workspace.value}
          onValueChange={(value) => {
            if (value) workspace.pick(value);
          }}
          items={[
            ...(workspace.scratchAvailable
              ? [{ value: SCRATCH_WORKSPACE, label: gt`Personal workspace` }]
              : []),
            ...workspace.projects.map((project) => ({
              value: project.id as string,
              label: project.title as string,
            })),
          ]}
        >
          <ComposerSelectControl aria-label={gt`Workspace`} className="min-w-0 max-w-56">
            <FolderIcon aria-hidden />
            <SelectValue placeholder={gt`Choose a project`} />
          </ComposerSelectControl>
          <SelectPopup alignItemWithTrigger={false} matchTriggerWidth={false}>
            {workspace.scratchAvailable ? (
              <SelectItem value={SCRATCH_WORKSPACE}>
                <T>Personal workspace</T>
              </SelectItem>
            ) : null}
            {workspace.projects.map((project) => (
              <SelectItem key={project.id} value={project.id}>
                {project.title}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      )}
      <div role="group" aria-label={gt`Model`} className="flex min-w-0">
        <BotModelPicker
          environmentId={environmentId}
          projectId={workspace.project?.id ?? null}
          value={workspace.modelSelection}
          onChange={workspace.setModelSelection}
        />
      </div>
    </>
  );
}

/** What the choices come down to, or what is missing before anything can be made. */
export function NewBotWorkspaceNote({
  workspace,
  holdsUp,
}: {
  readonly workspace: NewBotWorkspace;
  /** Everything else is there, so the workspace is what keeps the bot from being made. */
  readonly holdsUp: boolean;
}) {
  const { missing, copiesInPlace, project } = workspace;
  return (
    <div className="flex flex-col gap-0.5 px-1 text-xs leading-5 text-muted-foreground">
      <p
        className={cn(
          "wrap-anywhere",
          (copiesInPlace || (missing && holdsUp)) && "text-warning-foreground",
        )}
      >
        {missing ? (
          workspace.projects.length === 0 ? (
            <T>Add a project first, so the bot has somewhere to work.</T>
          ) : (
            <T>Choose the project this bot works in.</T>
          )
        ) : copiesInPlace ? (
          <T>A copy must start in a different workspace than the original bot.</T>
        ) : project !== null ? (
          <StartTruncatedPath path={project.workspaceRoot} className="block" />
        ) : workspace.everywhere ? (
          <T>Leads all your projects. The work itself is done by their captains and bots.</T>
        ) : (
          <T>Its own private folder, separate from your projects.</T>
        )}
      </p>
      {workspace.hasModel ? null : (
        <p>
          <T>No providers yet. The bot uses whatever you connect later.</T>
        </p>
      )}
    </div>
  );
}
