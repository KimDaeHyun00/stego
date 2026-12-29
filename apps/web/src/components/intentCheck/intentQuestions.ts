import type { IntentGap } from "@stego-dev/shared/intentCheck";
import { msg } from "gt-react";

/** An answer in the user's own voice, because it goes out as part of their message. */
export interface IntentAnswer {
  readonly label: string;
  readonly detail: string;
}

/** What to ask about each gap. The first answer is the one that is easiest to take back. */
export const INTENT_QUESTIONS: Record<
  IntentGap,
  { readonly question: string; readonly answers: ReadonlyArray<IntentAnswer> }
> = {
  deletion: {
    question: msg("What exactly should go away?"),
    answers: [
      {
        label: msg("Show me the list first"),
        detail: msg("Delete nothing before I agree to it"),
      },
      {
        label: msg("Only what nothing uses"),
        detail: msg("Leave out anything another part refers to"),
      },
      {
        label: msg("Everything that fits"),
        detail: msg("Go ahead without asking me again"),
      },
    ],
  },
  release: {
    question: msg("Where should the release go?"),
    answers: [
      {
        label: msg("To testers or a preview first"),
        detail: msg("My users get nothing new yet"),
      },
      {
        label: msg("To everyone, right away"),
        detail: msg("This is the live version my users get"),
      },
      {
        label: msg("Only prepare it"),
        detail: msg("Build and check it, then stop before the release"),
      },
    ],
  },
  database: {
    question: msg("Which database should this change?"),
    answers: [
      {
        label: msg("The local or test one"),
        detail: msg("Leave the live data alone"),
      },
      {
        label: msg("The live one, after a backup"),
        detail: msg("Back it up first, then change the real data"),
      },
      {
        label: msg("None yet"),
        detail: msg("Write the change and show it to me, but do not run it"),
      },
    ],
  },
  rewrite: {
    question: msg("How much of the code may change?"),
    answers: [
      {
        label: msg("One part first"),
        detail: msg("Start where it helps most, so that I can check the result"),
      },
      {
        label: msg("All of it, step by step"),
        detail: msg("Check after every step that everything still works"),
      },
      {
        label: msg("Nothing yet"),
        detail: msg("Tell me what you would change and why"),
      },
    ],
  },
  direction: {
    question: msg("What should get better?"),
    answers: [
      {
        label: msg("What gets in the way most"),
        detail: msg("Find the biggest problems and fix those first"),
      },
      {
        label: msg("How it looks"),
        detail: msg("Layout, spacing, colors and type"),
      },
      {
        label: msg("How well it runs"),
        detail: msg("Errors, speed and things that break"),
      },
    ],
  },
};
