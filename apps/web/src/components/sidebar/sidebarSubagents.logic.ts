import { scopedThreadKey, scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@stego-dev/client-runtime/state/thread-status";

/** Subagents listed per level until "Show more". One at work, or open on screen, always shows. */
const SUBAGENT_PREVIEW_COUNT = 5;

/** What the user chose for a thread's subagents. Until then they show while any is at work. */
export type SidebarSubagentView = "closed" | "open" | "all";

export interface SidebarSubagentRow {
  readonly thread: EnvironmentThreadShell;
  readonly key: string;
  readonly parentKey: string;
  /** Per level, outermost first, whether that level goes on below this row. The last is its own. */
  readonly rails: ReadonlyArray<boolean>;
}

export interface SidebarSubagentGroup {
  readonly count: number;
  readonly workingCount: number;
  readonly expanded: boolean;
  readonly rows: ReadonlyArray<SidebarSubagentRow>;
  readonly openKey: string | null;
}

const AT_WORK: ReadonlySet<ThreadListStatus> = new Set([
  "approval",
  "input",
  "request",
  "preparing",
  "working",
  "waiting",
]);

export const isSubagentAtWork = (thread: EnvironmentThreadShell) =>
  AT_WORK.has(resolveThreadListStatus(thread));

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

/** The subagents under each thread that has some, as the rows to draw below it. */
export function sidebarSubagentGroups(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly openKey: string | null;
  readonly views: ReadonlyMap<string, SidebarSubagentView>;
}): ReadonlyMap<string, SidebarSubagentGroup> {
  const { openKey } = input;
  const children = new Map<string, EnvironmentThreadShell[]>();
  const subagentKeys = new Set<string>();
  for (const thread of input.threads) {
    const { parentThreadId, relationshipToParent } = thread.lineage;
    if (relationshipToParent !== "subagent" || parentThreadId === null) continue;
    if (thread.archivedAt !== null) continue;
    subagentKeys.add(keyOf(thread));
    const parentKey = scopedThreadKey(scopeThreadRef(thread.environmentId, parentThreadId));
    const siblings = children.get(parentKey);
    if (siblings) siblings.push(thread);
    else children.set(parentKey, [thread]);
  }

  const below = (key: string): ReadonlyArray<EnvironmentThreadShell> =>
    (children.get(key) ?? []).flatMap((child) => [child, ...below(keyOf(child))]);
  const mustShow = (thread: EnvironmentThreadShell) =>
    [thread, ...below(keyOf(thread))].some(
      (candidate) => isSubagentAtWork(candidate) || keyOf(candidate) === openKey,
    );

  const groups = new Map<string, SidebarSubagentGroup>();
  for (const rootKey of children.keys()) {
    if (subagentKeys.has(rootKey)) continue;
    const all = below(rootKey);
    const workingCount = all.filter(isSubagentAtWork).length;
    const view = input.views.get(rootKey);
    const expanded =
      view === undefined
        ? workingCount > 0 || all.some((thread) => keyOf(thread) === openKey)
        : view !== "closed";
    const rows: SidebarSubagentRow[] = [];
    const list = (parentKey: string, rails: ReadonlyArray<boolean>) => {
      const shown = (children.get(parentKey) ?? [])
        .toSorted(
          (left, right) =>
            Number(isSubagentAtWork(right)) - Number(isSubagentAtWork(left)) ||
            Date.parse(right.createdAt) - Date.parse(left.createdAt),
        )
        .filter(
          (thread, index) => view === "all" || index < SUBAGENT_PREVIEW_COUNT || mustShow(thread),
        );
      shown.forEach((thread, index) => {
        const key = keyOf(thread);
        const ownRails = [...rails, index < shown.length - 1];
        rows.push({ thread, key, parentKey, rails: ownRails });
        list(key, ownRails);
      });
    };
    if (expanded) list(rootKey, []);
    groups.set(rootKey, { count: all.length, workingCount, expanded, rows, openKey });
  }
  return groups;
}
