import { scopedThreadKey, scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { EnvironmentId, WorkSource } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";

import { openThreadFindOnQuery } from "../chat/threadFindStore";

/**
 * Goes back to where something was said: a bot's task, or the message itself in a code session,
 * which find brings into view by some of its words.
 */
export function useOpenWorkSource(environmentId: EnvironmentId) {
  const navigate = useNavigate();
  return async (source: WorkSource, words: string | null): Promise<void> => {
    if (source.surface === "bot") {
      if (source.botId === undefined) return;
      await navigate({
        to: "/bots",
        search: {
          environment: environmentId,
          bot: source.botId,
          ...(source.botTaskId === undefined ? {} : { task: source.botTaskId }),
          ...(source.swarmId === undefined ? {} : { swarm: source.swarmId }),
        },
      });
      return;
    }
    if (source.threadId === null) return;
    const threadId = source.threadId;
    await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
    if (words === null || source.messageId === null) return;
    openThreadFindOnQuery(scopedThreadKey(scopeThreadRef(environmentId, threadId)), {
      query: words,
      start: { entryId: source.messageId, occurrence: 0 },
    });
  };
}
