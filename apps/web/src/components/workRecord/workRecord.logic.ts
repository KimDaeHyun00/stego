import type {
  WorkLink,
  WorkLinkKind,
  WorkLinkSource,
  WorkLogItem,
  WorkLogState,
  WorkSource,
} from "@stego-dev/contracts";
import { groupBy } from "effect/Array";
import { msg, type Msg } from "gt-react";

import type { DotMatrixMark } from "../dotMatrix.logic";
import type { TaskStep } from "../TaskSteps";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { collapseHarnessPrompt } from "../chat/harnessSlashCommands";

export type WorkRecordTab = "checklist" | "links";

export interface WorkRecordSearch {
  /** Absent for the checklist, so the plain address stays plain. */
  readonly tab?: "links" | undefined;
  readonly environment?: string | undefined;
  /** The entry of the checklist that is open. */
  readonly item?: string | undefined;
}

export function workRecordSearchFromUrl(raw: Record<string, unknown>): WorkRecordSearch {
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
  return {
    tab: raw.tab === "links" ? "links" : undefined,
    environment: text(raw.environment),
    item: text(raw.item),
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

/** What an entry is called: in the note's words, or in the user's own until there is one. */
export function workTitle({ instruction, note }: WorkLogItem): string | null {
  if (note !== undefined) return note.title;
  const text = collapseHarnessPrompt(instruction);
  const first = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /\p{L}/u.test(line) && !/^https?:\/\/\S+$/iu.test(line));
  return compactBotPreviewText(first ?? text);
}

/** What came of it in a sentence. A failure and a question to the user keep their own words. */
export function workOutcome({ note, state, summary }: WorkLogItem): string | null {
  const noted = note?.summary || null;
  return state === "failed" || state === "needs_you" ? (summary ?? noted) : (noted ?? summary);
}

/** The agent's own list, or else what the note says the work consisted of. */
export function workSteps({ note, state, steps }: WorkLogItem): ReadonlyArray<TaskStep> {
  if (steps?.length) {
    return steps.map((step) =>
      step.status === "running" && state !== "working" ? { ...step, status: "pending" } : step,
    );
  }
  return (note?.steps ?? []).map(({ done, text }, index) => ({
    id: String(index),
    text,
    status: done ? "completed" : "pending",
  }));
}

export interface WorkDay {
  readonly heading: string;
  /** By conversation, the one with the newest entry first. */
  readonly groups: ReadonlyArray<{
    readonly source: WorkSource;
    readonly items: ReadonlyArray<WorkLogItem>;
  }>;
  /** What was only asked or talked over: nothing there can be done or left undone. */
  readonly questions: ReadonlyArray<WorkLogItem>;
  /** How much got done that day, or null when some of it has not been read. */
  readonly done: number | null;
}

const isOpen = (item: WorkLogItem) => FILTER_OF_STATE[item.state] === "open";
// Whatever waits for somebody comes before what gets along by itself.
const NOW_ORDER = ["needs_you", "working", "queued"];

const conversationOf = (source: WorkSource): string =>
  (source.surface === "bot" ? (source.swarmId ?? source.botId) : source.threadId) ?? source.title;

/** What is going on now, and everything that is over, day by day. `items` come newest first. */
export function workOverview(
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
): { readonly now: ReadonlyArray<WorkLogItem>; readonly days: ReadonlyArray<WorkDay> } {
  const shown = items.filter((item) => filter === "all" || FILTER_OF_STATE[item.state] === filter);
  const days = Object.entries(
    groupBy(
      shown.filter((item) => !isOpen(item)),
      (item) => headingOf(item.requestedAt),
    ),
  );
  return {
    now: shown
      .filter(isOpen)
      .toSorted((left, right) => NOW_ORDER.indexOf(left.state) - NOW_ORDER.indexOf(right.state)),
    days: days.map(([heading, ofDay], index) => {
      const work = ofDay.filter((item) => item.note?.question !== true);
      return {
        heading,
        groups: Object.values(groupBy(work, ({ source }) => conversationOf(source))).map(
          (ofGroup) => ({ source: ofGroup[0].source, items: ofGroup }),
        ),
        questions: ofDay.filter((item) => item.note?.question === true),
        done:
          hasMore && index === days.length - 1
            ? null
            : work.filter(({ state }) => state === "done").length,
      };
    }),
  };
}

export interface LinkDay {
  readonly heading: string;
  /** The links that came with one message, newest message first. */
  readonly messages: ReadonlyArray<ReadonlyArray<WorkLink>>;
}

/** Links by the day and the message they were last given in, because that is why they belong together. */
export function linkDays(
  links: ReadonlyArray<WorkLink>,
  headingOf: (givenAt: string) => string,
): ReadonlyArray<LinkDay> {
  const given = links.filter(({ sources }) => sources.length > 0);
  return Object.entries(groupBy(given, ({ sources }) => headingOf(sources[0]!.givenAt))).map(
    ([heading, ofDay]) => ({
      heading,
      messages: Object.values(
        groupBy(ofDay, ({ id, sources: [latest] }) =>
          String(latest?.messageId ?? latest?.botTaskId ?? latest?.swarmId ?? id),
        ),
      ),
    }),
  );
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
