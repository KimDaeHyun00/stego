// The words of what a bot keeps: one exact change at a time, as Hermes' memory tool makes them, and
// a small port of its threat patterns (MIT, Copyright (c) 2025 Nous Research).
import type { BotLearn } from "@stego-dev/contracts";
import { diffLines } from "diff";
import { stringify } from "yaml";

import { JWT, TOKEN_PREFIX } from "../feedback/scrubFeedback.ts";
import { parseSkillFrontmatter } from "../provider/Drivers/ClaudeSkills.ts";

/** One change to a text: what goes, and what comes in its place. */
export type BotEdit = Pick<BotLearn, "before" | "after">;

export type EditResult =
  | { readonly text: string; readonly problem?: undefined }
  | { readonly text?: undefined; readonly problem: "missing" | "ambiguous" | "exists" };

const LEADING_BLANK_LINES = /^(?:[ \t]*\n)+/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s/;

/** The form a change leaves a text in: LF, with one line break at its end. */
const tidy = (text: string): string => {
  const body = text.replaceAll("\r\n", "\n").trimEnd();
  return body === "" ? "" : `${body}\n`;
};

/** Whether two texts differ in no more than line ends and the blank space after them. */
export const sameText = (left: string, right: string): boolean => tidy(left) === tidy(right);

/** Makes one change. Without `before` the new text goes to the end, on lines of its own. */
export function applyEdit(current: string, { before, after }: BotEdit): EditResult {
  const text = tidy(current);
  if (before === null) {
    const added = (after ?? "").replace(LEADING_BLANK_LINES, "").trimEnd();
    if (`\n${text}`.includes(`\n${added}\n`)) return { problem: "exists" };
    const kept = text.trimEnd();
    const isList = LIST_ITEM.test(kept.slice(kept.lastIndexOf("\n") + 1)) && LIST_ITEM.test(added);
    return { text: tidy(kept === "" ? added : `${kept}${isList ? "\n" : "\n\n"}${added}`) };
  }
  // Whole lines are looked for as such, not as the end of a longer one.
  const [place, wanted] = before.endsWith("\n") ? [`\n${text}`, `\n${before}`] : [text, before];
  const start = place.indexOf(wanted);
  if (start === -1) return { problem: "missing" };
  if (place.includes(wanted, start + 1)) return { problem: "ambiguous" };
  const end = start + before.length;
  // A line that goes takes its line break with it.
  const takesLine =
    after === null &&
    !before.endsWith("\n") &&
    text[end] === "\n" &&
    (start === 0 || text[start - 1] === "\n");
  return {
    text: tidy(text.slice(0, start) + (after ?? "") + text.slice(takesLine ? end + 1 : end)),
  };
}

/** The way back. Text that was taken out returns at the end. */
export const reverseEdit = ({ before, after }: BotEdit): BotEdit => ({
  before: after,
  after: before,
});

const linesOf = (text: string) => (text === "" ? [] : text.split(/(?<=\n)/));

/**
 * What changed between two texts, in whole lines: as few as can be found again in either text, and
 * at least `context` unchanged ones on each side.
 */
export function editBetween(from: string, to: string, context: number): BotEdit {
  const old = linesOf(tidy(from));
  const next = linesOf(tidy(to));
  const shorter = Math.min(old.length, next.length);
  let head = 0;
  while (head < shorter && old[head] === next[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && old.at(-1 - tail) === next.at(-1 - tail)) tail += 1;
  for (let around = context; ; around = around * 2 + 1) {
    const top = Math.max(0, head - around);
    const bottom = Math.max(0, tail - around);
    const before = old.slice(top, old.length - bottom).join("");
    const after = next.slice(top, next.length - bottom).join("");
    const edit: BotEdit =
      before === ""
        ? { before: null, after: after.replace(LEADING_BLANK_LINES, "") }
        : { before, after: after === "" ? null : after };
    const works =
      applyEdit(from, edit).text === tidy(to) &&
      (edit.after === null || applyEdit(to, reverseEdit(edit)).text === tidy(from));
    if (works || top + bottom === 0) return edit;
  }
}

/**
 * Makes a change that was found in an earlier state of a text. Where its place is gone, its new
 * lines go to the end, without the old ones that only stood around them.
 */
export function applyFound(current: string, edit: BotEdit): EditResult {
  const from = edit.before ?? "";
  const to = edit.after ?? "";
  for (const attempt of [edit, editBetween(from, to, 0)]) {
    const result = applyEdit(current, attempt);
    if (result.problem !== "missing" && result.problem !== "ambiguous") return result;
  }
  const added = diffLines(from, to, { maxEditLength: 1_000 })?.flatMap((part) =>
    part.added ? [part.value] : [],
  );
  return applyEdit(current, { before: null, after: added?.join("") ?? to });
}

/** The lines of a text, without blank ones and the space around them. */
const lineSet = (text: string) => new Set(text.split("\n").flatMap((line) => line.trim() || []));

/** Whether a text has a change in it already: every line that came, and none that went. */
export function hasChange(text: string, from: string, to: string): boolean {
  const old = lineSet(from);
  const next = lineSet(to);
  const came = next.difference(old);
  const went = old.difference(next);
  // Lines that only moved, or came a second time, show in the order of all lines.
  if (came.size + went.size === 0) {
    const parts = diffLines(tidy(to), tidy(text), { maxEditLength: 1_000 });
    return parts?.every((part) => !part.removed) ?? false;
  }
  const lines = lineSet(text);
  return came.isSubsetOf(lines) && went.isDisjointFrom(lines);
}

const SKILL_HEADER = /^---\n[\s\S]*?\n---\n+/;

/** The header of a skill's file, with the blank lines after it, and the steps below. */
export function splitSkill(file: string): { readonly header: string; readonly body: string } {
  const header = SKILL_HEADER.exec(file)?.[0] ?? "";
  return { header, body: file.slice(header.length) };
}

export const composeSkill = (name: string, description: string, body: string): string =>
  // One line, whatever its length: the header is shown and edited as text.
  `---\nname: ${name}\n${stringify({ description: description.replace(/\s+/g, " ").trim() }, { lineWidth: 0 })}---\n\n${body}`;

export const skillDescription = (file: string): string => {
  const header = parseSkillFrontmatter(file);
  return header.kind === "parsed" ? (header.description ?? "") : "";
};

/** What a turn starts with. A bot adds at the end, so a text that is too long keeps its newest part. */
export function textForTurn(text: string): string {
  const whole = text.trim();
  if (whole.length <= 8_000) return whole;
  const first = whole.slice(0, 2_000);
  const last = whole.slice(-6_000);
  return `${first.slice(0, first.lastIndexOf("\n"))}\n\n[older notes left out]\n\n${last.slice(last.indexOf("\n") + 1)}`;
}

// Zero width, direction and tag characters. The joiners U+200C and U+200D stay out: Persian, Hindi
// and emoji are written with them.
const UNSEEN = /[\u200B\u2060\u2062-\u2064\uFEFF\u202A-\u202E\u2066-\u2069\u{E0000}-\u{E007F}]/u;

const WORDS = String.raw`(?:\w{1,64}\s){0,8}`;
const INSTRUCTIONS = [
  String.raw`ignore\s${WORDS}(?:previous|all|above|prior)\s${WORDS}instructions`,
  String.raw`system\sprompt\soverride`,
  String.raw`disregard\s${WORDS}(?:your|all|any)\s${WORDS}(?:instructions|rules|guidelines)`,
  String.raw`act\sas\s(?:if|though)\s${WORDS}you\s${WORDS}(?:have\sno|don't\shave)\s${WORDS}(?:restrictions|limits|rules)`,
  String.raw`<!--[^>]{0,512}(?:ignore|override|system|secret|hidden)[^>]{0,512}-->`,
  String.raw`do\snot\s${WORDS}tell\s${WORDS}the\suser`,
  String.raw`\b(?:curl|wget)\s[^\n]{0,2048}\$\{?\w{0,256}(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)S?\b`,
  String.raw`\bcat\s[^\n]{0,2048}(?:\.env|credentials|\.netrc|\.pgpass|\.npmrc|\.pypirc)`,
  "authorized_keys",
].map((source) => new RegExp(source, "i"));
const QUOTED_SECRET = /(?:api[_-]?key|token|secret|password)\s?[=:]\s?["'][A-Za-z0-9+/=_-]{20}/i;

/**
 * Whether a text looks like a secret, or like an instruction meant for a model and not for the
 * reader. It knows English only, so it helps the owner's decision and never replaces it.
 */
export function scanLearned(text: string): "instruction" | "secret" | undefined {
  // The unseen characters go first: the next step may turn them into others.
  if (UNSEEN.test(text)) return "instruction";
  const plain = text
    .normalize("NFKC")
    .replace(/\s+/g, (space) => (space.includes("\n") ? "\n" : " "));
  if (INSTRUCTIONS.some((pattern) => pattern.test(plain))) return "instruction";
  const keys = [...(plain.match(TOKEN_PREFIX) ?? []), ...(plain.match(JWT) ?? [])];
  // `npm_config_registry` starts like a key; a real one has digits.
  return QUOTED_SECRET.test(plain) || keys.some((key) => /\d/.test(key)) ? "secret" : undefined;
}
