import type { BotFileKind, BotLearn } from "@stego-dev/contracts";
import { structuredPatch } from "diff";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

/** The two documents every bot has; it can have many skills. */
export type BotDocument = Exclude<BotFileKind, "skill">;

export const BOT_FILE_NAME: Record<BotDocument, string> = {
  soul: "SOUL.md",
  memory: "MEMORY.md",
};

type SkillKey = `skill:${string}`;

/** One of the texts a bot keeps: a document, or a skill by its name. */
export type BotFileKey = BotDocument | SkillKey;

export const skillKey = (name: string): SkillKey => `skill:${name}`;
export const isSkillKey = (key: string): key is SkillKey => key.startsWith("skill:");
export const skillName = (key: SkillKey) => key.slice("skill:".length);

export const learnedFile = ({ file, skill = "" }: BotLearn): BotFileKey =>
  file === "skill" ? skillKey(skill) : file;

/** Who wants to keep what, in one line. */
export function learnHeading(
  bot: string,
  { after, before, earlier, file, outside, skill = "" }: BotLearn,
  resolve: MessageResolver,
): string {
  if (outside === true) {
    if (file === "skill") {
      return resolve(msg`The skill ${{ name: skill }} was changed outside Stego`);
    }
    const name = BOT_FILE_NAME[file];
    return resolve(
      earlier === true
        ? msg`${{ file: name }} has text from before the update`
        : msg`${{ file: name }} was changed outside Stego`,
    );
  }
  if (file === "soul") return resolve(msg`${{ bot }} wants to change how it works`);
  if (file === "memory") {
    return resolve(
      after === null
        ? msg`${{ bot }} wants to forget this`
        : msg`${{ bot }} wants to remember this`,
    );
  }
  return resolve(
    before === null
      ? msg`${{ bot }} wants to learn a skill: ${{ name: skill }}`
      : after === null
        ? msg`${{ bot }} wants to delete the skill ${{ name: skill }}`
        : msg`${{ bot }} wants to improve the skill ${{ name: skill }}`,
  );
}

/** What the server puts back above the steps when the owner has rewritten them. */
const SKILL_HEADER = /^---\n[\s\S]*?\n---\n+/;

/**
 * A new skill's file as what it is for and its steps. A header that begins in any other way than
 * with a name and a description stands as it is, so that nothing in it goes unseen.
 */
export function splitSkill(
  text: string,
  name: string,
): { readonly about: string; readonly steps: string } {
  const header = SKILL_HEADER.exec(text)?.[0] ?? "";
  const plain = `---\nname: ${name}\ndescription: `;
  return {
    about: header.startsWith(plain)
      ? header.slice(plain.length, header.lastIndexOf("\n---"))
      : header.trimEnd(),
    steps: text.slice(header.length),
  };
}

/** A change line by line, as a patch marks it, with what lies between two places left out. */
export function changedLines(before: string, after: string | null): ReadonlyArray<string> {
  const { hunks } = structuredPatch("", "", before, after ?? "", undefined, undefined, {
    context: 3,
  });
  return hunks.flatMap(({ lines }, index) => [
    ...(index === 0 ? [] : ["⋯"]),
    // The note that a text ends without a line break.
    ...lines.filter((line) => !line.startsWith("\\")),
  ]);
}
