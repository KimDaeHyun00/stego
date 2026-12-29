import type { IntentCheckMode } from "@stego-dev/contracts";
import { msg, type Msg } from "gt-react";

/** How far an agent checks what the user means before it starts, from least to most. */
export const INTENT_CHECK_MODES: ReadonlyArray<{
  readonly mode: IntentCheckMode;
  readonly label: string | Msg;
  readonly detail: string;
}> = [
  {
    mode: "fast",
    label: msg({ context: "how much an agent asks before it starts" })`Fast`,
    detail: msg("Starts right away on the likeliest reading and asks nothing."),
  },
  {
    mode: "smart",
    label: msg({ context: "how much an agent asks before it starts" })`Smart`,
    detail: msg("Asks one question when something important is open."),
  },
  {
    mode: "grill",
    label: msg("Grill Me"),
    detail: msg("Goes through every open decision with you before any work."),
  },
];

export const intentCheckMode = (mode: IntentCheckMode) =>
  INTENT_CHECK_MODES.find((candidate) => candidate.mode === mode)!;
