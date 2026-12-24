import { parseScopedThreadKey, scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { formatSubagentDisplayTitle } from "@stego-dev/client-runtime/state/subagent-display";
import { resolveThreadActivityTimestamp } from "@stego-dev/client-runtime/state/thread-sort";
import { resolveThreadListStatus } from "@stego-dev/client-runtime/state/thread-status";
import {
  AuthOrchestrationOperateScope,
  isProviderNativeSubagentThread,
  type ScopedThreadRef,
} from "@stego-dev/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { BotIcon, ChevronDownIcon } from "lucide-react";
import { Fragment, useEffect } from "react";

import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment, threadFamilies } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { AgentStatusMark, threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { DotMatrix } from "../DotMatrix";
import { resolveWorkingStartedAt } from "../Sidebar.logic";
import { MemberModel } from "../swarm/MemberModel";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { RelativeTimeLabel, WorkingDuration } from "./SidebarRowTime";
import {
  isSubagentAtWork,
  type SidebarSubagentGroup,
  type SidebarSubagentRow,
  type SidebarSubagentView,
} from "./sidebarSubagents.logic";

/** The shell leaves finished subagents out; this keeps them in the thread list while it is held. */
export function useThreadFamily(threadKey: string | null) {
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- holds the thread's family in the thread family registry while its subagents are listed
  useEffect(() => {
    const ref = threadKey === null ? null : parseScopedThreadKey(threadKey);
    return ref === null
      ? undefined
      : threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [threadKey]);
}

/** How many subagents a thread has, opening and closing them. */
export function SidebarSubagentToggle(props: {
  readonly threadKey: string;
  readonly group: SidebarSubagentGroup;
  readonly onViewChange: (threadKey: string, view: SidebarSubagentView) => void;
}) {
  const gt = useGT();
  const { count, expanded, workingCount } = props.group;
  const label =
    workingCount > 0
      ? gt`${plural(
          { count: workingCount },
          {
            one: part`${{ count: workingCount }} subagent working`,
            other: part`${{ count: workingCount }} subagents working`,
          },
        )}`
      : gt`${plural(
          { count },
          {
            one: part`${{ count }} subagent`,
            other: part`${{ count }} subagents`,
          },
        )}`;
  return (
    <SharedTooltipTrigger
      render={
        <button
          type="button"
          aria-label={label}
          aria-expanded={expanded}
          data-sidebar-disclosure-for={props.threadKey}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            props.onViewChange(props.threadKey, expanded ? "closed" : "open");
          }}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm text-secondary-label text-xs tabular-nums outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        />
      }
      side="top"
      label={label}
    >
      <BotIcon aria-hidden className="size-3.5 shrink-0" />
      {count}
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 transition-transform motion-reduce:transition-none",
          !expanded && "-rotate-90",
        )}
      />
    </SharedTooltipTrigger>
  );
}

// In spacing units: the middle of the thread's own mark, one level's indent, a row's title line.
const RAIL_START = 4.5;
const INDENT = 5;
const TITLE_CENTER = 3.5;
const units = (count: number) => `calc(var(--spacing) * ${count})`;

/** The lines from a subagent up to what started it. Adapted from Orca's LineageGuides (MIT). */
function SubagentGuides({ rails }: { readonly rails: ReadonlyArray<boolean> }) {
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 *:absolute">
      {rails.map((goesOn, level) => {
        const insetInlineStart = units(RAIL_START + INDENT * level);
        const rail = "inset-y-0 border-s border-sidebar-foreground/20";
        // The levels never change place within a row.
        const key = `level-${level}`;
        if (level < rails.length - 1) {
          return goesOn ? <span key={key} className={rail} style={{ insetInlineStart }} /> : null;
        }
        return (
          <Fragment key={key}>
            {goesOn ? <span className={rail} style={{ insetInlineStart }} /> : null}
            <span
              className={cn(
                "top-0 w-2.5 border-b border-sidebar-foreground/20",
                !goesOn && "rounded-es-md border-s",
              )}
              style={{ insetInlineStart, height: units(TITLE_CENTER) }}
            />
          </Fragment>
        );
      })}
    </span>
  );
}

function SubagentRow(props: {
  readonly row: SidebarSubagentRow;
  readonly isOpen: boolean;
  /** The thread on screen when it is of this family: a subagent can open beside it. */
  readonly panelRef: ScopedThreadRef | null;
  readonly onThreadActivate: (threadRef: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const trigger = useSideThreadTrigger();
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn);
  const canOperate = useEnvironmentScope(
    props.row.thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const { key, parentKey, rails, thread } = props.row;
  const status = resolveThreadListStatus(thread);
  // Its own turn may be over while it waits for the subagents below it.
  const runStatus =
    status === "waiting" ? status : (thread.source.activityRunStatus ?? thread.source.status);
  const working = isSubagentAtWork(thread);
  const startedAt = working ? resolveWorkingStartedAt(thread) : null;
  // One that lives inside its agent has no turn of its own to stop.
  const stop =
    working && !isProviderNativeSubagentThread(thread.source)
      ? [
          {
            label: gt`Stop`,
            disabled: !canOperate,
            separatorBefore: true,
            run: () =>
              void interruptTurn({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
          },
        ]
      : [];
  return (
    <li className="relative list-none">
      <SubagentGuides rails={rails} />
      <button
        type="button"
        data-sidebar-row={key}
        data-sidebar-parent={parentKey}
        aria-current={props.isOpen ? "page" : undefined}
        style={{ paddingInlineStart: units(2.5 + INDENT * rails.length) }}
        className={cn(
          "flex h-11 w-full min-w-0 cursor-pointer gap-2 rounded-lg pe-2 pt-1 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
          props.isOpen
            ? "bg-sidebar-row-active dark:bg-sidebar-foreground/10"
            : "hover:bg-sidebar-row-hover",
        )}
        {...trigger(
          (intent) =>
            openSideThread({
              threadRef: scopeThreadRef(thread.environmentId, thread.id),
              panelRef: props.panelRef,
              intent,
              navigate: props.onThreadActivate,
            }),
          { menu: stop, panel: props.panelRef !== null },
        )}
      >
        <span className="flex h-5 w-4 shrink-0 items-center justify-center">
          {status === "approval" ? (
            <DotMatrix mark="approve" />
          ) : status === "input" ? (
            <DotMatrix mark="answer" />
          ) : (
            <AgentStatusMark status={runStatus} />
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span
            dir="auto"
            className={cn(
              "block truncate text-sm leading-5",
              working || props.isOpen ? "text-sidebar-foreground" : "text-sidebar-muted-foreground",
            )}
          >
            {formatSubagentDisplayTitle(thread.title)}
          </span>
          <span className="sr-only">{threadRelationshipStatusLabel(runStatus, messages)}</span>
          <span className="flex h-4 min-w-0 items-center gap-1 text-xs text-secondary-label">
            <MemberModel
              member={{ modelSelection: thread.modelSelection, threadId: thread.id }}
              environmentId={thread.environmentId}
              className="gap-1 text-secondary-label"
            />
            <span className="shrink-0 whitespace-nowrap">
              ·{" "}
              {startedAt !== null ? (
                <WorkingDuration environmentId={thread.environmentId} startedAt={startedAt} />
              ) : (
                <RelativeTimeLabel timestamp={resolveThreadActivityTimestamp(thread)} />
              )}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

/** A thread's subagents, and theirs, as a tree below its row. */
export function SidebarSubagentTree(props: {
  readonly threadKey: string;
  readonly group: SidebarSubagentGroup;
  readonly panelRef: ScopedThreadRef | null;
  readonly onThreadActivate: (threadRef: ScopedThreadRef) => void;
  readonly onViewChange: (threadKey: string, view: SidebarSubagentView) => void;
}) {
  const gt = useGT();
  const { group, threadKey } = props;
  useThreadFamily(threadKey);
  const hiddenCount = group.count - group.rows.length;
  return (
    // The row above is dragged by its list item, which this sits in.
    <ul
      aria-label={gt`Subagents`}
      className="pb-1"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {group.rows.map((row) => (
        <SubagentRow
          key={row.key}
          row={row}
          isOpen={row.key === group.openKey}
          panelRef={props.panelRef}
          onThreadActivate={props.onThreadActivate}
        />
      ))}
      {hiddenCount > 0 ? (
        <li className="list-none">
          <button
            type="button"
            data-sidebar-row={`${threadKey}:more-subagents`}
            data-sidebar-parent={threadKey}
            onClick={() => props.onViewChange(threadKey, "all")}
            className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg ps-7.5 pe-2 text-start text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
            {gt`${plural(
              { count: hiddenCount },
              {
                one: part`Show ${{ count: hiddenCount }} more`,
                other: part`Show ${{ count: hiddenCount }} more`,
              },
            )}`}
          </button>
        </li>
      ) : null}
    </ul>
  );
}
