import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type SuggestedReplyInput,
} from "@stego-dev/contracts";
import { useSyncExternalStore } from "react";

import { useServerConfigs } from "../../state/entities";
import { useEnvironmentQueryData } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";

// Shared by every mounted composer and kept across remounts. Ids can repeat across environments.
let dismissedKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readDismissed = () => dismissedKeys;

/**
 * The reply to insert when Tab or the hint accepts it. The hint unmounts a render after typing
 * starts, so a late accept must not prepend the reply to a draft that has text.
 */
export function suggestedReplyToAccept(suggestion: string | null, draft: string): string | null {
  return draft.length === 0 ? suggestion : null;
}

/**
 * What the empty message box offers to send next, until Escape dismisses it. Writing one costs a
 * model request, so name an answer only while the box has room for a reply to it.
 */
export function useSuggestedReply(
  environmentId: EnvironmentId,
  answer: SuggestedReplyInput | null,
): { readonly suggestion: string | null; readonly dismiss: () => void } {
  const config = useServerConfigs().get(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const enabled =
    canOperate &&
    config?.settings.promptSuggestionsEnabled === true &&
    config.environment.capabilities.suggestedReplies === true;
  const reply = useEnvironmentQueryData(
    enabled && answer !== null
      ? serverEnvironment.suggestedReply({ environmentId, input: answer })
      : null,
  );
  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed);
  const answerId = answer === null ? "" : "runId" in answer ? answer.runId : answer.taskId;
  const key = `${environmentId}\u0000${answerId}`;
  return {
    suggestion: dismissed.has(key) ? null : reply,
    dismiss: () => {
      dismissedKeys = new Set(dismissedKeys).add(key);
      for (const listener of listeners) listener();
    },
  };
}
