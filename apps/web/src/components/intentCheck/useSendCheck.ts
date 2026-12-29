import type { IntentCheck, WorkRule } from "@stego-dev/contracts";
import type { ComposerDispatchMode } from "@stego-dev/client-runtime/state/composer-dispatch";
import { findIntentGap, type IntentGap } from "@stego-dev/shared/intentCheck";
import { useRef, useState } from "react";

import type { ComposerSubmissionIntent } from "~/composer-logic";
import type { ConversationIntentCheck } from "./useIntentCheck";

/** A rule that asks for a model which is not there. */
export interface UnmetRule {
  readonly rule: WorkRule;
  readonly wanted: string;
}

/** Why a message waits: a rule cannot be followed, or its words leave something important open. */
export type SendCheck =
  | ({ readonly type: "model" } & UnmetRule)
  | { readonly type: "intent"; readonly gap: IntentGap };

interface HeldSend {
  /** Changes with every attempt, so that a send into an open question moves the focus back to it. */
  readonly id: number;
  readonly check: SendCheck;
  /** The composer and the words it is about. Once either changes, the question is moot. */
  readonly targetKey: string;
  readonly text: string;
  readonly dispatchMode?: ComposerDispatchMode | undefined;
  readonly submissionIntent?: ComposerSubmissionIntent | undefined;
}

/** What a message says about the check, or nothing while the machine's own setting covers it. */
function intentCheckOf(
  check: ConversationIntentCheck | null,
  settled: boolean,
): IntentCheck | undefined {
  if (check === null || (!check.picked && !settled)) return undefined;
  return { mode: check.mode, ...(settled ? { settled: true } : {}) };
}

/** Holds a message until its user has said what is missing, and remembers that they have. */
export function useSendCheck({
  targetKey,
  text: draftText,
  intentCheck,
  unmetRule = null,
}: {
  readonly targetKey: string;
  readonly text: string;
  readonly intentCheck: ConversationIntentCheck | null;
  readonly unmetRule?: UnmetRule | null;
}) {
  const [stored, setStored] = useState<HeldSend | null>(null);
  // Read while a message goes out, which is before the answer to its question has rendered.
  const settledKey = useRef<string | null>(null);
  const keyOf = (text: string) => `${targetKey}\n${text}`;
  const asks = intentCheck?.mode === "smart";
  const held =
    stored !== null &&
    stored.targetKey === targetKey &&
    stored.text === draftText &&
    (stored.check.type === "intent" ? asks : stored.check.rule.id === unmetRule?.rule.id)
      ? stored
      : null;
  return {
    held,
    /** What a message of these words needs first. `opensWork` is false for one that follows up. */
    find: (
      text: string,
      { modelSettled, opensWork }: { readonly modelSettled: boolean; readonly opensWork: boolean },
    ): SendCheck | null => {
      if (unmetRule !== null && !modelSettled) return { type: "model", ...unmetRule };
      if (!asks || !opensWork || settledKey.current === keyOf(text)) return null;
      const gap = findIntentGap(text);
      return gap === null ? null : { type: "intent", gap };
    },
    hold: (send: Omit<HeldSend, "id" | "targetKey">) =>
      setStored((previous) => ({ ...send, targetKey, id: (previous?.id ?? 0) + 1 })),
    release: () => setStored(null),
    settle: (text: string) => {
      settledKey.current = keyOf(text);
    },
    readIntentCheck: (text: string) =>
      intentCheckOf(intentCheck, settledKey.current === keyOf(text)),
  };
}
