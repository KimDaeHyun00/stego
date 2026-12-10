import { msg, type Msg } from "gt-react";

/**
 * One click in the creation dialog fills name and purpose from a card, so the user never
 * starts from a blank bot. Content is a constant table: `msg` here, `useMessages()` where rendered.
 */
export interface BotSuggestion {
  readonly id: string;
  readonly name: string | Msg;
  readonly purpose: string | Msg;
}

export const BOT_SUGGESTIONS: ReadonlyArray<BotSuggestion> = [
  {
    id: "pr-reviewer",
    name: msg({ context: "bot suggestion name" })`PR Reviewer`,
    purpose: msg`Review pull requests: check correctness, tests, and style. Summarize findings as review comments.`,
  },
  {
    id: "issue-triager",
    name: msg({ context: "bot suggestion name" })`Issue Triager`,
    purpose: msg`Triage new issues: reproduce when possible, label by area, propose priority and first steps.`,
  },
  {
    id: "refactor-runner",
    name: msg({ context: "bot suggestion name" })`Refactor Runner`,
    purpose: msg`Execute refactoring tasks safely: small steps, run checks after each, never change behavior.`,
  },
  {
    id: "test-writer",
    name: msg({ context: "bot suggestion name" })`Test Writer`,
    purpose: msg`Write tests for uncovered code: follow repo test conventions, focus on regression risks.`,
  },
  {
    id: "docs-keeper",
    name: msg({ context: "bot suggestion name" })`Docs Keeper`,
    purpose: msg`Keep documentation accurate: find drift between docs and code, propose minimal updates.`,
  },
  {
    id: "dependency-gardener",
    name: msg({ context: "bot suggestion name" })`Dependency Gardener`,
    purpose: msg`Audit and update dependencies: check changelogs, run verification, flag breaking changes.`,
  },
];
