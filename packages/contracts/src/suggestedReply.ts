import * as Schema from "effect/Schema";

import { RunId, ThreadId } from "./baseSchemas.ts";
import { BotId, BotTaskId } from "./bot.ts";

/** The answer to suggest a reply to. It has to be the last one of its thread or bot. */
export const SuggestedReplyInput = Schema.Union([
  Schema.Struct({ threadId: ThreadId, runId: RunId }),
  Schema.Struct({ botId: BotId, taskId: BotTaskId }),
]);
export type SuggestedReplyInput = typeof SuggestedReplyInput.Type;

/** What the user may want to send next, in their own voice. Null when nothing is worth offering. */
export const SuggestedReply = Schema.NullOr(Schema.String);
export type SuggestedReply = typeof SuggestedReply.Type;
