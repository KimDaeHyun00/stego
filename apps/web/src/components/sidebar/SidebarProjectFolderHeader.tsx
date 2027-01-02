import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { groupIconFallbacks } from "@stego-dev/client-runtime/state/project-grouping";
import type { ContextMenuSource } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { memo, useState } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ProjectFavicon } from "../ProjectFavicon";
import { SidebarFolderRow } from "./SidebarFolderRow";
import { SidebarRenameInput } from "./SidebarRenameInput";

/** The folder's sidebar tree row; its thread rows name it as their parent. */
export function sidebarFolderRowId(projectKey: string) {
  return `folder:${projectKey}`;
}

/** The folder's header while its name is being written. */
function RenamedProjectFolder(props: {
  group: SidebarProjectSnapshot;
  parentRowId: string | undefined;
  onRename: (group: SidebarProjectSnapshot, title: string | null) => void;
}) {
  const gt = useGT();
  const { group, onRename } = props;
  const [title, setTitle] = useState(group.displayName);
  return (
    <li
      className={cn(
        "relative flex h-8 list-none items-center gap-2.5 px-(--sidebar-row-content-inset)",
        props.parentRowId === undefined && "mt-2 first:mt-0",
      )}
    >
      <ProjectFavicon
        project={group}
        fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
        className="size-4 shrink-0"
      />
      <SidebarRenameInput
        label={gt`Project name`}
        title={title}
        onTitleChange={setTitle}
        onCommit={() => onRename(group, title)}
        onCancel={() => onRename(group, null)}
        className="-mx-1"
      />
    </li>
  );
}

/** A project folder of threads. */
export const SidebarProjectFolderHeader = memo(function SidebarProjectFolderHeader(props: {
  group: SidebarProjectSnapshot;
  parentRowId?: string | undefined;
  /** Null while the project has no active threads. */
  collapsed: boolean | null;
  hiddenThreads: readonly EnvironmentThreadShell[];
  hidesOpenThread: boolean;
  isRenaming: boolean;
  /** Null leaves the name as it is. */
  onRename: (group: SidebarProjectSnapshot, title: string | null) => void;
  onToggle: (group: SidebarProjectSnapshot) => void;
  onNewThread: (group: SidebarProjectSnapshot) => void;
  onContextMenu: (
    group: SidebarProjectSnapshot,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const { group, hiddenThreads } = props;
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const hasHiddenThreads = hiddenThreads.length > 0;
  const dot = hasHiddenThreads
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  if (props.isRenaming) {
    return (
      <RenamedProjectFolder
        group={group}
        parentRowId={props.parentRowId}
        onRename={props.onRename}
      />
    );
  }
  return (
    <SidebarFolderRow
      rowId={sidebarFolderRowId(group.projectKey)}
      parentRowId={props.parentRowId}
      icon={
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
        />
      }
      name={group.displayName}
      collapsed={props.collapsed}
      hiddenCount={hiddenThreads.length}
      dot={dot}
      current={props.hidesOpenThread}
      actionLabel={gt`New thread in ${{ project: group.displayName }}`}
      onAction={() => props.onNewThread(group)}
      onToggle={() => props.onToggle(group)}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onContextMenu(
          group,
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        );
      }}
    />
  );
});
