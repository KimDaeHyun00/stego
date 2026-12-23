import { msg, type Msg } from "gt-react";

import { WORKWEEK } from "./botRoutines.logic";

/** A routine worth having, filled in with one click. */
export interface BotRoutineIdea {
  readonly id: string;
  readonly name: string | Msg;
  readonly instruction: string | Msg;
  readonly timeOfDay: string;
  readonly weekdays: ReadonlyArray<number>;
}

export const BOT_ROUTINE_IDEAS: ReadonlyArray<BotRoutineIdea> = [
  {
    id: "morning-brief",
    name: msg({ context: "routine idea" })`Morning brief`,
    instruction: msg`Look at what changed in this project since yesterday. Tell me what is new, what broke, and what needs a decision from me.`,
    timeOfDay: "09:00",
    weekdays: WORKWEEK,
  },
  {
    id: "green-tests",
    name: msg({ context: "routine idea" })`Keep the tests green`,
    instruction: msg`Run the test suite. If something fails, find the cause and propose the smallest fix.`,
    timeOfDay: "07:00",
    weekdays: WORKWEEK,
  },
  {
    id: "weekly-summary",
    name: msg({ context: "routine idea" })`Weekly summary`,
    instruction: msg`Summarize this week's changes in a few bullet points I can share with the team.`,
    timeOfDay: "17:00",
    weekdays: [5],
  },
  {
    id: "dependency-check",
    name: msg({ context: "routine idea" })`Dependency check`,
    instruction: msg`List outdated dependencies, say which updates are safe, and point out breaking changes.`,
    timeOfDay: "10:00",
    weekdays: [1],
  },
];
