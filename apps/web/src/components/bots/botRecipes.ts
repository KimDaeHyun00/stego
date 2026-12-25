import { DEFAULT_BOT_PURPOSE, type Bot } from "@stego-dev/contracts";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { WORKWEEK } from "./botRoutines.logic";

/** A bot worth having: what it is for, what it hands in, and the first thing to ask it. */
export interface BotRecipe {
  readonly id: string;
  readonly avatarHue: number;
  readonly name: string | Msg;
  /** What it does for you, in a line. */
  readonly line: string | Msg;
  /** Its purpose: the job, what it hands in, and where it stops. */
  readonly purpose: string | Msg;
  /** The kind of answer to expect from it. */
  readonly sample: string | Msg;
  /** The first thing to ask it. It waits in the composer for its owner to finish and send. */
  readonly ask: string | Msg;
  /** When it could do this by itself. Off until its owner has seen it work, unless it is `on`. */
  readonly routine?: {
    readonly timeOfDay: string;
    readonly weekdays: ReadonlyArray<number>;
    readonly on?: boolean;
    /** What a scheduled run does, where that is not the first ask again. */
    readonly ask?: string | Msg;
  };
  readonly planGate?: boolean;
  /** It reads pull requests or issues, so their host has to be signed in. */
  readonly readsCodeHost?: boolean;
  /** Its work is outside any repository. */
  readonly worksAnywhere?: boolean;
}

/** Bots that belong together. A captain joins them where the project has none yet. */
export interface BotTeamRecipe {
  readonly id: string;
  readonly name: string | Msg;
  readonly line: string | Msg;
  readonly members: ReadonlyArray<BotRecipe>;
}

/*
 * These are the jobs the makers of agent harnesses recommend for a first bot: the use cases of Grok
 * Bot, the scheduled tasks of Claude Code and Codex, Cursor's featured automations, and the bot
 * templates of OpenClaw and Orca. All of them have each bot do one job, name where it stops, and get
 * a schedule once its owner has seen it work. The words are ours.
 */

/** The one over every project, for the role `chief`. */
export const CHIEF_RECIPE: BotRecipe = {
  id: "chief",
  avatarHue: 224,
  name: msg({ context: "recommended bot name, coordinates the others" })`Master`,
  line: msg`The one you talk to. Leads every project through its captain`,
  purpose: msg`Be the one I talk to about all my projects. Give each piece of work to the captain of its project, follow it until it is done, and bring me one answer: what was done, what was checked, and what still needs me.`,
  sample: msg`The shop's new checkout page is done and its tests pass. The admin page needs one decision from you: may it delete old orders?`,
  ask: msg`Look at my projects and propose a team for the ones that need it, with the AI that suits each bot.`,
};

/** The one that leads a project's bots, for the role `master`. */
export const MASTER_RECIPE: BotRecipe = {
  id: "master",
  avatarHue: 222,
  name: msg({ context: "recommended bot name, leads the other bots of its project" })`Captain`,
  line: msg`Takes a goal, splits it and hands it out`,
  purpose: msg`Be the first one I turn to. Understand the goal, split it into clear pieces and hand each one to the teammate it fits. Finish small things yourself. Bring me one answer: what was done, what was checked, and what still needs me.`,
  sample: msg`Split into three: the fix is in, its tests pass, and the docs are being updated. One thing needs you: should the old setting stay?`,
  ask: msg`Look at this project and suggest three things the team should start with, the most useful one first.`,
};

const PR_REVIEWER: BotRecipe = {
  id: "pr-reviewer",
  avatarHue: 258,
  name: msg({ context: "bot suggestion name" })`PR Reviewer`,
  line: msg`Finds what could break before you merge`,
  purpose: msg`Review this project's open pull requests, or the current branch when there are none. Read the whole change and the code around it. List what could break, missing tests and risky edits, most serious first, each with its file and line. Report here only: do not comment, approve, merge or push unless I ask.`,
  sample: msg`#128 can lose unsaved drafts: save() is not awaited (src/draft.ts:42) and no test covers it. The other two are safe to merge.`,
  ask: msg`Review the open pull requests and tell me which one needs me first.`,
  routine: { timeOfDay: "09:30", weekdays: WORKWEEK },
  readsCodeHost: true,
};

const BUG_HUNTER: BotRecipe = {
  id: "bug-hunter",
  avatarHue: 331,
  name: msg({ context: "bot suggestion name" })`Bug Hunter`,
  line: msg`Reproduces a bug and finds where it starts`,
  purpose: msg`Find the cause of the bugs I hand you. Reproduce each one first, with the fewest steps or a failing test. Then say where it starts and why, with file and line, and propose the smallest fix. Change code only after I agree.`,
  sample: msg`Reproduced in two steps. The total is rounded before tax is added (src/cart.ts:88), so it is one cent off. The fix is one line. Should I make it?`,
  ask: msg`Find the cause of this bug: `,
  planGate: true,
};

const TEST_KEEPER: BotRecipe = {
  id: "test-keeper",
  avatarHue: 5,
  name: msg({ context: "bot suggestion name" })`Test Keeper`,
  line: msg`Runs the checks and explains what fails`,
  purpose: msg`Keep this project's tests green. Run the checks the project defines and look at failed CI runs. Tell a real failure from a flaky one, and explain each with its cause, file and line. Propose the smallest fix. Never skip, delete or loosen a test to make it pass.`,
  sample: msg`412 of 413 tests pass. "Keeps the draft" fails since yesterday's change to save() (src/draft.ts:42). It is a real bug, not a flaky test.`,
  ask: msg`Run the checks and tell me what fails and why.`,
  routine: { timeOfDay: "08:30", weekdays: WORKWEEK },
};

const MORNING_BRIEF: BotRecipe = {
  id: "morning-brief",
  avatarHue: 37,
  name: msg({ context: "bot suggestion name" })`Morning Brief`,
  line: msg`What changed, what broke, what needs you`,
  purpose: msg`Keep me up to date on this project. Read what changed since your last brief: commits, pull requests, issues and failing checks. Write at most ten short lines: what is new, what broke, and what needs a decision from me, with links. Do not change anything.`,
  sample: msg`New: sign-in with a passkey (#131). Broken: the nightly build, since 2 a.m. Needs you: #128 has waited two days for a review.`,
  ask: msg`Brief me on this project: what is new, what broke, and what needs a decision from me.`,
  routine: { timeOfDay: "09:00", weekdays: WORKWEEK, on: true },
};

const RELEASE_WRITER: BotRecipe = {
  id: "release-writer",
  avatarHue: 26,
  name: msg({ context: "bot suggestion name" })`Release Writer`,
  line: msg`Drafts the notes for your next release`,
  purpose: msg`Write release notes people want to read. Take what was merged since the last release tag and sort it into new, fixed and changed, in plain words and without commit hashes. Draft here for me to edit: do not tag, publish or push.`,
  sample: msg`New: sign in with a passkey. Fixed: drafts no longer disappear when you switch tabs. Changed: search also looks at file names.`,
  ask: msg`Draft release notes for everything merged since the last release.`,
  routine: { timeOfDay: "16:00", weekdays: [5] },
};

const MARKET_SCOUT: BotRecipe = {
  id: "market-scout",
  avatarHue: 200,
  name: msg({ context: "bot suggestion name" })`Market Scout`,
  line: msg`What other products shipped, with links`,
  purpose: msg`Follow the products I name and keep the list in your memory. Read their own changelogs, release notes and pricing pages, and tell me what is new since last time, with a link and a date for every item. Leave out what has no source, and say so when nothing changed.`,
  sample: msg`Two updates this week: one product added scheduled runs (Dec 18), another raised its team price from $20 to $25 (Dec 20). Links below.`,
  ask: msg`Follow these products for me: `,
  routine: {
    timeOfDay: "09:00",
    weekdays: [1],
    ask: msg`Tell me what the products on your list shipped since last time.`,
  },
  worksAnywhere: true,
};

const SECURITY_CHECKER: BotRecipe = {
  id: "security-checker",
  avatarHue: 230,
  name: msg({ context: "bot suggestion name" })`Security Checker`,
  line: msg`Looks for leaked secrets and risky code`,
  purpose: msg`Check the latest changes for security problems: leaked keys, injection, missing permission checks and unsafe defaults. Report only what you verified, most serious first, with file and line and how it could be abused. Never print a secret's value. Do not change code unless I ask.`,
  sample: msg`One real problem: anyone signed in can delete another person's file, because the owner is not checked (api/files.ts:57). No leaked keys.`,
  ask: msg`Check the last week of changes for security problems.`,
  routine: { timeOfDay: "10:00", weekdays: [1] },
};

const DEPENDENCY_GARDENER: BotRecipe = {
  id: "dependency-gardener",
  avatarHue: 142,
  name: msg({ context: "bot suggestion name" })`Dependency Gardener`,
  line: msg`Outdated and unsafe packages, most urgent first`,
  purpose: msg`Keep this project's packages healthy. List outdated and vulnerable ones, most urgent first. Read their changelogs and say which updates are safe and which break something. Update only the group I pick, then run the project's checks.`,
  sample: msg`1 security fix, 6 safe updates, 2 that need work. Start with the security fix: it changes one line and all checks pass.`,
  ask: msg`List the outdated and vulnerable packages and say which are safe to update.`,
  routine: { timeOfDay: "10:30", weekdays: [1] },
};

const ISSUE_TRIAGER: BotRecipe = {
  id: "issue-triager",
  avatarHue: 20,
  name: msg({ context: "bot suggestion name" })`Issue Triager`,
  line: msg`Sorts new issues and spots duplicates`,
  purpose: msg`Sort this project's new issues. For each one, propose a label and a priority, point out duplicates and say what is missing. Show me a short table, most urgent first. Do not label, close or answer anything unless I ask.`,
  sample: msg`5 new issues. Most urgent: #140, the app closes on startup on Windows. #138 repeats #121. #137 has no steps to reproduce it.`,
  ask: msg`Sort the new issues: labels, priority, duplicates and what is missing.`,
  routine: { timeOfDay: "10:00", weekdays: WORKWEEK },
  readsCodeHost: true,
};

const DOCS_KEEPER: BotRecipe = {
  id: "docs-keeper",
  avatarHue: 42,
  name: msg({ context: "bot suggestion name" })`Docs Keeper`,
  line: msg`Finds pages that no longer match the code`,
  purpose: msg`Keep the documentation true. Compare it with the code and list what is wrong: the page, the line, and what it should say. Start with what a newcomer reads first. Change files only after I agree.`,
  sample: msg`3 lines are out of date. The README still asks for Node 20, but the project needs Node 26 (README.md:14). Should I fix all three?`,
  ask: msg`Compare the documentation with the code and list what is out of date.`,
  routine: { timeOfDay: "10:00", weekdays: [3] },
};

export const BOT_TEAM_RECIPES: ReadonlyArray<BotTeamRecipe> = [
  {
    id: "everyday-team",
    name: msg({ context: "recommended team of bots" })`Everyday team`,
    line: msg`Reviews your pull requests and briefs you every morning`,
    members: [PR_REVIEWER, MORNING_BRIEF],
  },
  {
    id: "release-team",
    name: msg({ context: "recommended team of bots" })`Release team`,
    line: msg`Gets a version ready: checks, docs and release notes`,
    members: [TEST_KEEPER, DOCS_KEEPER, RELEASE_WRITER],
  },
  {
    id: "upkeep-team",
    name: msg({ context: "recommended team of bots" })`Upkeep team`,
    line: msg`Keeps packages, security and issues in order`,
    members: [DEPENDENCY_GARDENER, SECURITY_CHECKER, ISSUE_TRIAGER],
  },
];

export const BOT_RECIPE_GROUPS: ReadonlyArray<{
  readonly id: string;
  readonly label: string | Msg;
  readonly recipes: ReadonlyArray<BotRecipe>;
}> = [
  {
    id: "code",
    label: msg({ context: "kind of recommended bots" })`Code`,
    recipes: [PR_REVIEWER, BUG_HUNTER, TEST_KEEPER],
  },
  {
    id: "news",
    label: msg({ context: "kind of recommended bots" })`Keeping up`,
    recipes: [MORNING_BRIEF, RELEASE_WRITER, MARKET_SCOUT],
  },
  {
    id: "upkeep",
    label: msg({ context: "kind of recommended bots" })`Upkeep`,
    recipes: [SECURITY_CHECKER, DEPENDENCY_GARDENER, ISSUE_TRIAGER, DOCS_KEEPER],
  },
];

export const BOT_RECIPES: ReadonlyArray<BotRecipe> = [
  CHIEF_RECIPE,
  MASTER_RECIPE,
  ...BOT_RECIPE_GROUPS.flatMap((group) => group.recipes),
];

/** A goal is talked through with whoever leads. The others start on theirs as a task. */
export function recipeAskKind(recipe: BotRecipe): "chat" | "task" {
  return recipe === CHIEF_RECIPE || recipe === MASTER_RECIPE ? "chat" : "task";
}

/** The recipe a bot still follows word for word. */
export function recipeOfBot(
  bot: Pick<Bot, "purpose">,
  resolve: MessageResolver,
): BotRecipe | undefined {
  return BOT_RECIPES.find((recipe) => resolve(recipe.purpose) === bot.purpose);
}

/** What a bot does, short enough for one line where there is a recipe. Null when nobody said. */
export function botLine(bot: Pick<Bot, "purpose">, resolve: MessageResolver): string | null {
  if (bot.purpose === DEFAULT_BOT_PURPOSE) return null;
  const recipe = recipeOfBot(bot, resolve);
  return recipe === undefined ? bot.purpose : resolve(recipe.line);
}
