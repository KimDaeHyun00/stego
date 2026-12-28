import { useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_INTENT_CHECK_MODE,
  IntentCheckMode,
  type BotId,
  type EnvironmentId,
  type ThreadId,
} from "@stego-dev/contracts";
import * as Schema from "effect/Schema";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { serverEnvironment } from "~/state/server";
import { useWorkRecordSupported } from "../workRecord/useWorkRecordEnvironment";

const STORAGE_KEY = "t3code:intent-check-modes:v1";
const CONVERSATIONS_KEPT = 200;

const PickedModes = Schema.Array(
  Schema.Struct({ conversationId: Schema.String, mode: IntentCheckMode }),
);
const NOTHING_PICKED: typeof PickedModes.Type = [];

export interface ConversationIntentCheck {
  readonly mode: IntentCheckMode;
  /** Picked for this conversation. Without a pick it follows the machine's setting. */
  readonly picked: boolean;
  readonly setMode: (mode: IntentCheckMode) => void;
}

/**
 * How one conversation checks what its user means before work starts, or null where the server does
 * not know about it. A draft already has the id its thread will get, so a pick outlives the send.
 */
export function useIntentCheck(
  environmentId: EnvironmentId | null,
  conversationId: ThreadId | BotId | null,
): ConversationIntentCheck | null {
  const supported = useWorkRecordSupported(environmentId);
  const standard =
    useAtomValue(serverEnvironment.configValueAtom(environmentId))?.settings.intentCheckMode ??
    DEFAULT_INTENT_CHECK_MODE;
  const [picks, setPicks] = useLocalStorage(STORAGE_KEY, NOTHING_PICKED, PickedModes);
  if (!supported || conversationId === null) return null;
  const mode = picks.find((pick) => pick.conversationId === conversationId)?.mode ?? standard;
  return {
    mode,
    picked: mode !== standard,
    setMode: (next) =>
      setPicks((current) => {
        const others = current.filter((pick) => pick.conversationId !== conversationId);
        return next === standard
          ? others
          : [...others, { conversationId, mode: next }].slice(-CONVERSATIONS_KEPT);
      }),
  };
}
