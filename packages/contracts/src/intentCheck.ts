import * as Schema from "effect/Schema";

/**
 * What happens when a request leaves something important open. `fast` starts on the likeliest
 * reading, `smart` asks once before consequential work, `grill` interviews before any work.
 */
export const IntentCheckMode = Schema.Literals(["fast", "smart", "grill"]);
export type IntentCheckMode = typeof IntentCheckMode.Type;

export const DEFAULT_INTENT_CHECK_MODE: IntentCheckMode = "smart";

/** The check chosen for one message. Without it the environment's `intentCheckMode` applies. */
export const IntentCheck = Schema.Struct({
  mode: IntentCheckMode,
  /** The user already answered the check for this message, or chose to send it as written. */
  settled: Schema.optionalKey(Schema.Literal(true)),
});
export type IntentCheck = typeof IntentCheck.Type;
