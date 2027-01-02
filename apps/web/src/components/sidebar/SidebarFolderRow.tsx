import type { ProjectFolderDot } from "@stego-dev/client-runtime/state/thread-list";
import { msg, useMessages } from "gt-react";
import { ChevronDownIcon, PlusIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const FOLDER_MARKS = {
  attention: "approve",
  failed: "failed",
  unread: "done",
  working: "working",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "project folder status, read after its name" })`, needs you`,
  failed: msg({ context: "project folder status, read after its name" })`, failed`,
  unread: msg({ context: "project folder status, read after its name" })`, done`,
  working: msg({ context: "project folder status, read after its name" })`, working`,
} as const;

/**
 * A project in a sidebar list, above its rows. It reads like a shelf header: a trailing count and
 * chevron, with the count only while closed and a status mark whenever hidden rows need you.
 */
export function SidebarFolderRow({
  rowId,
  parentRowId,
  icon,
  name,
  collapsed,
  hiddenCount,
  dot,
  current,
  slidingHighlight = false,
  actionLabel,
  onAction,
  onToggle,
  onContextMenu,
}: {
  /** The folder's sidebar tree row; its rows name it as their parent. */
  readonly rowId: string;
  /** The row that closes this one away, if one does. */
  readonly parentRowId?: string | undefined;
  readonly icon: ReactNode;
  readonly name: string;
  /** Null while the project has no rows: with nothing to unfold, a press adds the first one. */
  readonly collapsed: boolean | null;
  readonly hiddenCount: number;
  readonly dot: ProjectFolderDot | null;
  /** What is open is hidden in here. */
  readonly current: boolean;
  /** The list marks its open row with a SlidingHighlight, so this one leaves it the background. */
  readonly slidingHighlight?: boolean;
  /** Names the button that adds to the project. */
  readonly actionLabel: string;
  readonly onAction: () => void;
  readonly onToggle: () => void;
  readonly onContextMenu: (event: MouseEvent) => void;
}) {
  const m = useMessages();
  const hasCount = collapsed && hiddenCount > 0;
  return (
    <li
      data-testid="sidebar-project-folder"
      className={cn(
        "group/project-folder relative list-none",
        parentRowId === undefined && "mt-2 first:mt-0",
      )}
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        data-sidebar-parent={parentRowId}
        data-highlight-key={rowId}
        aria-expanded={collapsed === null ? undefined : !collapsed}
        aria-current={current || undefined}
        onClick={collapsed === null ? onAction : onToggle}
        onContextMenu={onContextMenu}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          !current
            ? "hover:bg-sidebar-row-hover"
            : !slidingHighlight && "bg-sidebar-row-active dark:bg-sidebar-foreground/10",
        )}
      >
        {icon}
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90">
          {name}
        </span>
        {dot ? (
          <>
            <DotMatrix mark={FOLDER_MARKS[dot]} />
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </>
        ) : null}
        {/* Widens to the button beside it while that shows; empty, it also gives back its flex gap. */}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end group-hover/project-folder:min-w-4 group-has-[[data-sidebar-action-for]:focus]/project-folder:min-w-4 pointer-coarse:min-w-4",
            !hasCount &&
              "-ml-2.5 group-hover/project-folder:ml-0 group-has-[[data-sidebar-action-for]:focus]/project-folder:ml-0 pointer-coarse:ml-0",
          )}
        >
          {hasCount ? (
            <span className="text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-folder:invisible group-has-[[data-sidebar-action-for]:focus]/project-folder:invisible pointer-coarse:invisible">
              {hiddenCount}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed === null ? "invisible" : collapsed && "-rotate-90",
          )}
        />
      </button>
      {/* Sits over the count, which hides on hover or focus, and left of the chevron. */}
      <span className="absolute inset-y-0 right-6 flex items-center opacity-0 focus-within:opacity-100 group-hover/project-folder:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={actionLabel}
              onClick={onAction}
            />
          }
          label={actionLabel}
        >
          <PlusIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
    </li>
  );
}
