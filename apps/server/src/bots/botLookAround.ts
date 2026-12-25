// Look-around's pure core: when a scan is due, what the scan is asked, and what its reply means.
// Everything here is free of services so the schedule arithmetic and the reply parsing — the two
// places a silent regression costs real tokens or real suggestions — stay directly testable.
import {
  BOT_SUGGESTIONS_PER_SCAN,
  BOT_SUGGESTION_ASK_MAX_LENGTH,
  BOT_SUGGESTION_TITLE_MAX_LENGTH,
  BOT_SUGGESTION_WHY_MAX_LENGTH,
  BotLookAroundSettings,
  type BotLookAroundEvery,
} from "@stego-dev/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

/** Local hours each preset looks at, sorted; nothing runs at night. */
const LOOK_AROUND_HOURS: Record<BotLookAroundEvery, ReadonlyArray<number>> = {
  "every-4h": [8, 12, 16, 20],
  "every-2h": [8, 10, 12, 14, 16, 18, 20],
  "twice-daily": [8, 13],
  mornings: [8],
};

/**
 * The next waking slot after `from`, in the zone `from` carries. Slots are wall-clock hours, so
 * a scan owed while the server slept is not caught up — the schedule simply lands on the next
 * one, which is what a scan is for: the world it reads is always the current one.
 */
export function nextLookAroundRunAt(
  settings: Pick<BotLookAroundSettings, "enabled" | "every" | "weekdaysOnly">,
  from: DateTime.DateTime,
): DateTime.DateTime | null {
  if (!settings.enabled) return null;
  const hours = LOOK_AROUND_HOURS[settings.every];
  for (let offset = 0; offset <= 8; offset += 1) {
    const day = DateTime.add(from, { days: offset });
    const weekDay = DateTime.toParts(day).weekDay;
    if (settings.weekdaysOnly && (weekDay === 0 || weekDay === 6)) continue;
    for (const hour of hours) {
      // Resolve the wall time afresh per candidate, matching nextScheduledRunAt: keeping the
      // offset of `from` would pick the repeated fall-back hour once `from` is in it.
      const candidate = DateTime.mutate(day, (date) => date.setUTCHours(hour, 0, 0, 0));
      if (DateTime.toEpochMillis(candidate) > DateTime.toEpochMillis(from)) return candidate;
    }
  }
  return null;
}

const LookAroundSettingsJson = Schema.fromJsonString(BotLookAroundSettings);
// Encoding a validated settings object is total; the stringify inside cannot throw for one.
export const encodeLookAroundSettingsJson = Schema.encodeSync(LookAroundSettingsJson);

/** The stored settings of a bot row; absent or corrupt JSON reads as never configured (off). */
const decodeLookAroundSettingsJson = Schema.decodeSync(LookAroundSettingsJson);

export function lookAroundSettingsFromJson(json: string | null): BotLookAroundSettings | null {
  if (json === null) return null;
  try {
    return decodeLookAroundSettingsJson(json);
  } catch {
    return null;
  }
}

export interface ScanSuggestion {
  readonly title: string;
  readonly why: string;
  readonly ask: string;
  readonly link: string | null;
}

/** What the owner hears who answers a suggestion that is answered or replaced by now. */
export const SUGGESTION_GONE = "This has been answered or has changed. Look at it again.";

/** Titles match ignoring case and spacing, so a reworded-by-whitespace repeat is the same one. */
export function suggestionTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, " ").trim();
}

const ScanSuggestionJson = Schema.Struct({
  title: Schema.String,
  why: Schema.String,
  ask: Schema.String,
  link: Schema.optional(Schema.NullOr(Schema.String)),
});

/**
 * The suggestions block of a scan reply: the last ```suggestions fence, because a scan that
 * first drafts and then revises means its final word. Anything malformed reads as no
 * suggestions at all — a scan that cannot write its list cleanly should not write half of one.
 * Entries over a limit are dropped rather than truncated: a shortened ask is not the ask.
 */
export function parseScanSuggestions(text: string): ReadonlyArray<ScanSuggestion> {
  const matches = [...text.matchAll(/```suggestions(?:\s+json)?\s*\n([\s\S]*?)```/g)];
  const last = matches[matches.length - 1];
  if (last === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(last[1] ?? "");
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const decode = Schema.decodeUnknownSync(Schema.Array(ScanSuggestionJson));
  let entries: ReadonlyArray<typeof ScanSuggestionJson.Type>;
  try {
    entries = decode(parsed);
  } catch {
    return [];
  }
  return entries
    .map((entry) => ({
      title: entry.title.trim(),
      why: entry.why.trim(),
      ask: entry.ask.trim(),
      link: entry.link ?? null,
    }))
    .filter(
      (entry) =>
        entry.title.length > 0 &&
        entry.title.length <= BOT_SUGGESTION_TITLE_MAX_LENGTH &&
        entry.why.length > 0 &&
        entry.why.length <= BOT_SUGGESTION_WHY_MAX_LENGTH &&
        entry.ask.length > 0 &&
        entry.ask.length <= BOT_SUGGESTION_ASK_MAX_LENGTH,
    )
    .slice(0, BOT_SUGGESTIONS_PER_SCAN);
}

const DEFAULT_FOCUS =
  "Anything waiting on your owner: unfinished work in this project, failing checks, " +
  "follow-ups they promised, loose ends your own completed tasks left behind.";

function titleLines(heading: string, titles: ReadonlyArray<string>): ReadonlyArray<string> {
  return titles.length === 0
    ? []
    : [heading, ...titles.map((title) => `- ${JSON.stringify(title.replace(/\s+/g, " "))}`), ""];
}

/**
 * What a scan is asked. The history lists keep scans honest over time: what is already listed
 * must not repeat, what the owner started proves the kind they act on, and what they dismissed
 * is never suggested again in any wording.
 */
export function buildLookAroundPrompt(input: {
  readonly focus: string;
  readonly open: ReadonlyArray<string>;
  readonly started: ReadonlyArray<string>;
  readonly dismissed: ReadonlyArray<string>;
}): string {
  return [
    `Look around: find what is waiting on your owner and suggest up to ${BOT_SUGGESTIONS_PER_SCAN} next steps for their Up next list.`,
    "",
    "This run only reads. Read files and run read-only commands (`git log|show|diff|status`, directory listings, file reads) and suggest. You are in plan mode: anything you would change, suggest it instead. Do not edit MEMORY.md or any other file, do not run commands that change anything, and do not retry a refused command.",
    "",
    `Look for: ${input.focus.trim() || DEFAULT_FOCUS}`,
    "",
    ...titleLines("Still listed, do not repeat them:", input.open),
    ...titleLines("They started these recently, so they act on this kind:", input.started),
    ...titleLines(
      "They dismissed these: never suggest them again, in any wording:",
      input.dismissed,
    ),
    "Answer with one fenced block and nothing else after it, exactly in this shape:",
    "```suggestions json",
    '[{"title": "...", "why": "...", "ask": "...", "link": null}]',
    "```",
    `- title: what to do, under ${BOT_SUGGESTION_TITLE_MAX_LENGTH} characters.`,
    "- why: one sentence on why now.",
    "- ask: the message your owner would send you to do it, written as them.",
    "- link: the issue or pull request it is about when one exists, else null.",
    "- Write title, why and ask in the language of your purpose and of the titles above.",
    "Suggest only things with a concrete next step; when nothing is worth it, answer with an empty list.",
  ].join("\n");
}
