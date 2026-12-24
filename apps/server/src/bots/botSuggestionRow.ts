// Row shape and decode for bot_suggestions, shared by BotLookAroundService (writes) and
// BotService (subscription snapshots) so the two never drift on what a stored suggestion means.
// The snapshot reader cannot depend on the look-around service — the service depends on it for
// enqueueing started work.
import { BotError, BotHire, BotLearn, BotSuggestion } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface BotSuggestionRow {
  readonly suggestion_id: string;
  readonly bot_id: string;
  readonly title: string;
  readonly why: string;
  readonly ask: string;
  readonly link: string | null;
  readonly hire_json: string | null;
  readonly learn_json: string | null;
  readonly status: string;
  readonly created_at: string;
  readonly decided_at: string | null;
}

export const BOT_SUGGESTION_COLUMNS = `
  suggestion_id,
  bot_id,
  title,
  why,
  ask,
  link,
  hire_json,
  learn_json,
  status,
  created_at,
  decided_at
`;

const decodeSuggestion = Schema.decodeUnknownEffect(BotSuggestion);
export const BotHireJson = Schema.fromJsonString(BotHire);
const decodeHireJson = Schema.decodeUnknownEffect(BotHireJson);
export const BotLearnJson = Schema.fromJsonString(BotLearn);
const decodeLearnJson = Schema.decodeUnknownEffect(BotLearnJson);

export const decodeBotSuggestionRow = Effect.fnUntraced(
  function* (row: BotSuggestionRow) {
    return yield* decodeSuggestion({
      id: row.suggestion_id,
      botId: row.bot_id,
      title: row.title,
      why: row.why,
      ask: row.ask,
      link: row.link,
      ...(row.hire_json === null ? {} : { hire: yield* decodeHireJson(row.hire_json) }),
      ...(row.learn_json === null ? {} : { learn: yield* decodeLearnJson(row.learn_json) }),
      status: row.status,
      createdAt: row.created_at,
      decidedAt: row.decided_at,
    });
  },
  (effect, _row) =>
    effect.pipe(
      Effect.mapError(
        (cause) => new BotError({ message: "Could not decode bot suggestion row.", cause }),
      ),
    ),
);
