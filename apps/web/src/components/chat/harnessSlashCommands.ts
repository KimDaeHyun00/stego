import { msg } from "gt-react";

export type HarnessSlashCommand = "grill-me" | "plan" | "review";

export interface HarnessSlashCommandDefinition {
  readonly command: HarnessSlashCommand;
  readonly slashLabel: `/stg${HarnessSlashCommand}`;
  readonly description: string;
}

export interface ParsedHarnessSlashCommand {
  readonly command: HarnessSlashCommand;
  readonly argument: string;
}

export interface ParsedSwarmSlashCommand {
  readonly goal: string;
}

export const HARNESS_SLASH_COMMANDS: ReadonlyArray<HarnessSlashCommandDefinition> = [
  {
    command: "grill-me",
    slashLabel: "/stggrill-me",
    description: msg(
      "Interview me one question at a time on goals, edge cases, and tradeoffs before coding",
    ),
  },
  {
    command: "plan",
    slashLabel: "/stgplan",
    description: msg(
      "Inspect the codebase first and propose a step-by-step plan without editing files",
    ),
  },
  {
    command: "review",
    slashLabel: "/stgreview",
    description: msg(
      "Review current changes or a target for bugs, regressions, UX issues, and missing tests",
    ),
  },
];

const HARNESS_SLASH_COMMAND_SET: ReadonlySet<string> = new Set(
  HARNESS_SLASH_COMMANDS.map((entry) => entry.command),
);

const HARNESS_COMMAND_PATTERN = /^\/stg(grill-me|plan|review)(?:$|\s+([\s\S]*))$/i;
const SWARM_COMMAND_PATTERN = /^\/stgswarm(?:$|\s+([\s\S]*))$/i;

export function isHarnessSlashCommand(value: string): value is HarnessSlashCommand {
  return HARNESS_SLASH_COMMAND_SET.has(value);
}

export function parseHarnessSlashCommand(text: string): ParsedHarnessSlashCommand | null {
  const trimmed = text.trim();
  const match = HARNESS_COMMAND_PATTERN.exec(trimmed);
  if (!match) return null;
  const rawCommand = match[1]?.toLowerCase();
  if (!rawCommand || !isHarnessSlashCommand(rawCommand)) return null;
  const argument = (match[2] ?? "").trim();
  return { command: rawCommand, argument };
}

export function parseSwarmSlashCommand(text: string): ParsedSwarmSlashCommand | null {
  const trimmed = text.trim();
  const match = SWARM_COMMAND_PATTERN.exec(trimmed);
  if (!match) return null;
  return { goal: (match[1] ?? "").trim() };
}

// No slash in the headers: Antigravity runs a command it finds anywhere in a prompt.
function buildGrillMePrompt(argument: string): string {
  const focus =
    argument.length > 0
      ? `Topic / request:\n${argument}`
      : "Topic / request:\nUse the current conversation context and workspace changes as the topic.";

  return [
    "[Harness Mode: stggrill-me (Design Interview)]",
    "Do not edit any files or start implementing yet.",
    "Conduct a focused 1:1 interview to clarify the user's goal, key design decisions, edge cases, constraints, and tradeoffs before agreeing on a concrete plan:",
    "- Ask only ONE concise question per turn.",
    "- Include 2-3 concrete options with a clearly marked recommended default and brief rationale.",
    "- Inspect the codebase yourself instead of asking questions whose answers are already in the repository.",
    "- When the essential decisions are settled, summarize the agreed plan and ask for confirmation before writing code.",
    "- Reply in the same language the user used (or match the current conversation language if no topic was given).",
    "",
    focus,
  ].join("\n");
}

function buildPlanPrompt(argument: string): string {
  const focus =
    argument.length > 0
      ? `Target / task:\n${argument}`
      : "Target / task:\nUse the current conversation context and recent workspace state as the target.";

  return [
    "[Harness Mode: stgplan (Read-Only Implementation Plan)]",
    "Do not modify any files yet. First inspect the relevant codebase, then propose a clear, actionable plan structured as:",
    "1. Goal and scope",
    "2. Relevant files and current behavior",
    "3. Step-by-step implementation plan",
    "4. Key risks, edge cases, and tradeoffs",
    "5. Verification and test strategy",
    "End by asking the user to approve or adjust the plan before making changes.",
    "Reply in the same language the user used (or match the current conversation language if no target was given).",
    "",
    focus,
  ].join("\n");
}

function buildReviewPrompt(argument: string): string {
  const focus =
    argument.length > 0
      ? `Review target / focus:\n${argument}`
      : "Review target / focus:\nReview the current uncommitted workspace changes (such as git status and git diff) and recent conversation context.";

  return [
    "[Harness Mode: stgreview (Senior Code & UX Review)]",
    "Act as a senior reviewer. Do not edit files unless explicitly asked.",
    "Prioritize real issues ordered by severity:",
    "- Bugs, logic errors, race conditions, and behavioral regressions",
    "- Edge cases, error handling gaps, and security/permission issues",
    "- UX/accessibility problems and confusing failure states",
    "- Missing or weak test coverage",
    "For each finding, cite the exact file path (and symbol or line when available), explain the failure scenario or impact, and suggest a concrete fix.",
    "If no significant issues are found, state that clearly and note any remaining risks or verification gaps.",
    "Reply in the same language the user used (or match the current conversation language if no target was given).",
    "",
    focus,
  ].join("\n");
}

/**
 * Expands built-in harness slash commands (`/stggrill-me`, `/stgplan`, `/stgreview`) into structured
 * standard prompts at the Stego app layer so official CLIs work without any binary modification.
 * Non-matching text is returned unchanged.
 */
export function expandHarnessSlashCommand(text: string): string {
  const parsed = parseHarnessSlashCommand(text);
  if (parsed === null) return text;

  switch (parsed.command) {
    case "grill-me":
      return buildGrillMePrompt(parsed.argument);
    case "plan":
      return buildPlanPrompt(parsed.argument);
    case "review":
      return buildReviewPrompt(parsed.argument);
  }
}

// Stored prompts from before the `stg` names have `/plan` in the header.
const EXPANDED_PROMPT_PATTERN =
  /^\[Harness Mode: (?:\/|(stg))(grill-me|plan|review) \([^\n]*\)\]\n[\s\S]*?\n\n(?:Topic \/ request|Target \/ task|Review target \/ focus):\n([\s\S]*)$/;

/**
 * Turns a prompt that `expandHarnessSlashCommand` wrote back into what the user typed, so a stored
 * message reads as `/stgplan the login page` and not as the template sent to the agent.
 */
export function collapseHarnessPrompt(prompt: string): string {
  const match = EXPANDED_PROMPT_PATTERN.exec(prompt);
  if (match === null) return prompt;
  const typed = `/${match[1] ?? ""}${match[2]}`;
  const argument = match[3]?.trim() ?? "";
  const withoutArgument = expandHarnessSlashCommand(`/stg${match[2]}`);
  return argument === "" || prompt.replace("Mode: /", "Mode: stg") === withoutArgument
    ? typed
    : `${typed} ${argument}`;
}
