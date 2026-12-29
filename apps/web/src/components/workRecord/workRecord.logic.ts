import type {
  WorkLink,
  WorkLinkKind,
  WorkLinkSource,
  WorkLogItem,
  WorkLogState,
} from "@stego-dev/contracts";
import { msg, type Msg } from "gt-react";

import type { DotMatrixMark } from "../dotMatrix.logic";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { collapseHarnessPrompt } from "../chat/harnessSlashCommands";

export type WorkRecordTab = "checklist" | "links";

export interface WorkRecordSearch {
  /** Absent for the checklist, so the plain address stays plain. */
  readonly tab?: "links" | undefined;
  readonly environment?: string | undefined;
}

export function workRecordSearchFromUrl(raw: Record<string, unknown>): WorkRecordSearch {
  return {
    tab: raw.tab === "links" ? "links" : undefined,
    environment:
      typeof raw.environment === "string" && raw.environment !== "" ? raw.environment : undefined,
  };
}

export const CHECKLIST_FILTERS = ["all", "open", "done", "ended"] as const;
export type ChecklistFilter = (typeof CHECKLIST_FILTERS)[number];

const FILTER_OF_STATE: Record<WorkLogState, ChecklistFilter> = {
  queued: "open",
  working: "open",
  needs_you: "open",
  done: "done",
  failed: "ended",
  stopped: "ended",
};

export const WORK_STATE_MARKS: Record<WorkLogState, DotMatrixMark> = {
  queued: "queued",
  working: "working",
  needs_you: "answer",
  done: "done",
  failed: "failed",
  stopped: "stopped",
};

export const WORK_LINK_KIND_LABELS: Record<WorkLinkKind, string | Msg> = {
  repository: msg({ context: "kind of a link the user shared" })`Repository`,
  skill: msg({ context: "kind of a link the user shared" })`Skill`,
  docs: msg({ context: "kind of a link the user shared" })`Docs`,
  pull_request: msg({ context: "kind of a link the user shared" })`Pull request`,
  issue: msg({ context: "kind of a link the user shared" })`Issue`,
  package: msg({ context: "kind of a link the user shared" })`Package`,
  design: msg({ context: "kind of a link the user shared" })`Design`,
  video: msg({ context: "kind of a link the user shared" })`Video`,
  file: msg({ context: "kind of a link the user shared" })`File`,
  page: msg({ context: "kind of a link the user shared" })`Web page`,
};

/** What was asked, on one line and as it was typed. Null when only files were sent. */
export function instructionTitle(instruction: string): string | null {
  return compactBotPreviewText(collapseHarnessPrompt(instruction));
}

export interface WorkDay {
  readonly heading: string;
  readonly items: ReadonlyArray<WorkLogItem>;
  /** How far the whole day is, or null when some of it has not been read. */
  readonly progress: { readonly done: number; readonly total: number } | null;
}

/** Cuts the list, newest first, at each new day and leaves out what the filter does. */
export function workDays(
  items: ReadonlyArray<WorkLogItem>,
  {
    filter,
    hasMore,
    headingOf,
  }: {
    readonly filter: ChecklistFilter;
    readonly hasMore: boolean;
    readonly headingOf: (requestedAt: string) => string;
  },
): ReadonlyArray<WorkDay> {
  const days: Array<{ readonly heading: string; readonly items: Array<WorkLogItem> }> = [];
  for (const item of items) {
    const heading = headingOf(item.requestedAt);
    const day = days.at(-1);
    if (day?.heading === heading) day.items.push(item);
    else days.push({ heading, items: [item] });
  }
  return days.flatMap((day, index) => {
    const shown = day.items.filter(
      (item) => filter === "all" || FILTER_OF_STATE[item.state] === filter,
    );
    if (shown.length === 0) return [];
    return [
      {
        heading: day.heading,
        items: shown,
        progress:
          hasMore && index === days.length - 1
            ? null
            : {
                done: day.items.filter((item) => item.state === "done").length,
                total: day.items.length,
              },
      },
    ];
  });
}

const FIND_WORDS_MAX = 40;

/**
 * The first run of words that a chat bubble shows as it was typed, for find to land on. Markdown,
 * links and chips are drawn as something else, so a run ends where one begins.
 */
export function wordsToFind(text: string): string | null {
  for (const line of collapseHarnessPrompt(text).split("\n")) {
    for (const run of line.split(/!?\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|[*_`~#>|<\\@$/[\](){}]+/)) {
      const words = run.replace(/^[\s\d.)+-]+/, "").trim();
      if (!/[\p{L}\p{N}]{2}/u.test(words)) continue;
      if (words.length <= FIND_WORDS_MAX) return words;
      const cut = words.slice(0, FIND_WORDS_MAX);
      return cut.replace(/\s+\S*$/, "");
    }
  }
  return null;
}

/**
 * What find looks for to land on a link. The words around it were tidied up, so only a single one
 * is sure to stand in the message as it is; a link that came alone is found by its own address.
 */
export function linkWordsToFind(
  link: Pick<WorkLink, "url">,
  source: Pick<WorkLinkSource, "excerpt">,
): string {
  const longest = source.excerpt
    .split(/[^\p{L}\p{N}]+/u)
    .reduce((best, word) => (word.length > best.length ? word : best), "");
  // The end of an address may have been cleaned, and "%" stands for a letter shown as itself.
  return longest.length > 1 ? longest : link.url.replace(/[?#%].*$/, "").replace(/\/$/, "");
}

/** An address as people say it: no scheme, no "www." and no slash at the end. */
export function shortAddress(url: string): string {
  return url.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "");
}
