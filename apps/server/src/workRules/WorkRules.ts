// The user's standing work rules, and the instructions in their messages that wait to become one.
// The tables are the state: every write sends a pulse, and each subscriber reads them again.
import {
  WorkRule,
  WorkRuleAsks,
  WorkRuleGrants,
  WorkRuleSuggestion,
  WorkRulesError,
  type BotId,
  type BotTaskId,
  type MessageId,
  type ProjectId,
  type ThreadId,
  type WorkRulesAskAgainInput,
  type WorkRulesCreateInput,
  type WorkRulesDecideInput,
  type WorkRulesDeleteInput,
  type WorkRulesMutationResult,
  type WorkRulesSnapshot,
  type WorkRulesUpdateInput,
  type WorkSurface,
} from "@stego-dev/contracts";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import {
  workRuleOccasion,
  workRuleTextKey,
  workRuleTopic,
} from "@stego-dev/shared/workPreferences";
import {
  WORK_RULES_TEXT_BUDGET,
  activeWorkRules,
  workRulesTextLength,
} from "@stego-dev/shared/workRules";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { scanMemorySecrets } from "../memory/ProjectMemoryService.ts";
import {
  WORK_SOURCE_COLUMNS,
  WORK_SOURCE_JOINS,
  workSourceOf,
  type WorkSourceRow,
} from "../workRecord/workSource.ts";

/** An instruction found in what the user wrote, and where they wrote it. */
export interface FoundInstruction {
  readonly text: string;
  readonly asks: WorkRuleAsks;
  readonly surface: WorkSurface;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly botId?: BotId | undefined;
  readonly botTaskId?: BotTaskId | undefined;
}

type MutationResult = typeof WorkRulesMutationResult.Type;

export class WorkRules extends Context.Service<
  WorkRules,
  {
    /** Every rule, the switched-off ones included. */
    readonly list: Effect.Effect<ReadonlyArray<WorkRule>, WorkRulesError>;
    readonly subscribe: () => Stream.Stream<WorkRulesSnapshot, WorkRulesError>;
    /** Keeps an instruction for the user to decide on, unless a rule or an earlier no covers it. */
    readonly suggest: (found: FoundInstruction) => Effect.Effect<void, WorkRulesError>;
    readonly decide: (input: WorkRulesDecideInput) => Effect.Effect<MutationResult, WorkRulesError>;
    readonly askAgain: (
      input: WorkRulesAskAgainInput,
    ) => Effect.Effect<MutationResult, WorkRulesError>;
    readonly create: (input: WorkRulesCreateInput) => Effect.Effect<MutationResult, WorkRulesError>;
    readonly update: (input: WorkRulesUpdateInput) => Effect.Effect<MutationResult, WorkRulesError>;
    readonly delete: (input: WorkRulesDeleteInput) => Effect.Effect<MutationResult, WorkRulesError>;
  }
>()("stego/workRules/WorkRules") {}

/** An unanswered card is about work long done by then. */
const UNDECIDED_KEPT_DAYS = 30;

interface RuleRow extends WorkSourceRow {
  readonly rule_id: string;
  readonly text: string;
  readonly scope_project_id: string | null;
  readonly code: number;
  readonly bots: number;
  readonly grants_json: string;
  readonly enabled: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SuggestionRow extends WorkSourceRow {
  readonly suggestion_id: string;
  readonly text: string;
  readonly asks_json: string;
  readonly created_at: string;
}

const GrantsJson = Schema.fromJsonString(WorkRuleGrants);
const decodeGrants = Schema.decodeUnknownEffect(GrantsJson);
const encodeGrants = Schema.encodeSync(GrantsJson);
const AsksJson = Schema.fromJsonString(WorkRuleAsks);
const decodeAsks = Schema.decodeUnknownEffect(AsksJson);
const encodeAsks = Schema.encodeSync(AsksJson);
const decodeRule = Schema.decodeUnknownEffect(WorkRule);
const decodeSuggestion = Schema.decodeUnknownEffect(WorkRuleSuggestion);

const failed = (message: string) => (cause: unknown) => new WorkRulesError({ message, cause });

const ruleOf = Effect.fnUntraced(function* (row: RuleRow) {
  return yield* decodeRule({
    id: row.rule_id,
    text: row.text,
    scope: { projectId: row.scope_project_id, code: row.code !== 0, bots: row.bots !== 0 },
    grants: yield* decodeGrants(row.grants_json),
    enabled: row.enabled !== 0,
    source: workSourceOf(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
});

const suggestionOf = Effect.fnUntraced(function* (row: SuggestionRow) {
  return yield* decodeSuggestion({
    id: row.suggestion_id,
    text: row.text,
    asks: yield* decodeAsks(row.asks_json),
    source: workSourceOf(row),
    createdAt: row.created_at,
  });
});

/** Whether a rule already gives everything an instruction asks for, so asking again adds nothing. */
function grantsAll({ grants, text }: WorkRule, found: FoundInstruction): boolean {
  const { asks } = found;
  const occasion = workRuleOccasion(text);
  if (asks.unknownModel !== null || occasion === "other") return false;
  // A rule for design says nothing about the rest of the work.
  if (occasion === "design" && workRuleOccasion(found.text) !== "design") return false;
  const wanted = [
    ...asks.skills.map((skill) => grants.skills.includes(skill)),
    ...(asks.model === null ? [] : [grants.model?.model === asks.model.model]),
    ...(asks.effort === null ? [] : [grants.effort === asks.effort]),
    ...(asks.delegation ? [grants.delegation] : []),
    ...(asks.swarm ? [grants.swarm] : []),
  ];
  return wanted.length > 0 && wanted.every(Boolean);
}

/** Refuses a rule that could never apply, would leak a secret, or would crowd every message. */
const checkRule = Effect.fnUntraced(function* (
  others: ReadonlyArray<WorkRule>,
  rule: Pick<WorkRule, "text" | "scope">,
) {
  if (!rule.scope.code && !rule.scope.bots) {
    return yield* new WorkRulesError({ message: "Choose code sessions, bots or both." });
  }
  if (scanMemorySecrets(rule.text).length > 0) {
    return yield* new WorkRulesError({
      message: "This looks like it holds a password or key. Leave it out of the rule.",
    });
  }
  if (workRulesTextLength(others, rule) > WORK_RULES_TEXT_BUDGET) {
    return yield* new WorkRulesError({
      message: "Your rules are too long together. Shorten one or turn one off first.",
    });
  }
});

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<void>();
  const notify = PubSub.publish(changes, undefined);
  const isoNow = Effect.map(DateTime.now, (now) => DateTime.formatIso(DateTime.toUtc(now)));
  const newId = random.uuidV4().pipe(Effect.mapError(failed("Could not save your rule.")));
  const undecidedSince = Effect.map(DateTime.now, (now) =>
    DateTime.formatIso(DateTime.subtract(now, { days: UNDECIDED_KEPT_DAYS })),
  );

  const list = sql<RuleRow>`
    SELECT
      row.rule_id,
      row.text,
      row.scope_project_id,
      row.code,
      row.bots,
      row.grants_json,
      row.enabled,
      row.created_at,
      row.updated_at,
      ${sql.literal(WORK_SOURCE_COLUMNS)}
    FROM work_rules AS row
    ${sql.literal(WORK_SOURCE_JOINS)}
    ORDER BY row.created_at DESC, row.rule_id
  `.pipe(
    NodeSqliteClient.readOnly,
    Effect.flatMap(Effect.forEach(ruleOf)),
    Effect.mapError(failed("Could not read your work rules.")),
  );

  const suggestions = (status: "pending" | "never") =>
    Effect.flatMap(
      undecidedSince,
      (since) => sql<SuggestionRow>`
        SELECT
          row.suggestion_id,
          row.text,
          row.asks_json,
          row.created_at,
          ${sql.literal(WORK_SOURCE_COLUMNS)}
        FROM work_rule_suggestions AS row
        ${sql.literal(WORK_SOURCE_JOINS)}
        WHERE row.status = ${status} AND (row.status = 'never' OR row.created_at >= ${since})
        ORDER BY row.created_at DESC, row.suggestion_id
      `,
    ).pipe(
      NodeSqliteClient.readOnly,
      Effect.flatMap(Effect.forEach(suggestionOf)),
      Effect.mapError(failed("Could not read what waits for your decision.")),
    );

  const snapshot = Effect.all({
    rules: list,
    // One from a deleted conversation has nothing left to decide about; a no still holds.
    suggestions: Effect.map(suggestions("pending"), (found) =>
      found.filter(({ source }) => source !== null),
    ),
    declined: suggestions("never"),
  });

  const subscribe: WorkRules["Service"]["subscribe"] = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a write landing mid-read is not missed.
        const pulses = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(snapshot),
          Stream.mapEffect(Stream.fromSubscription(pulses), () => snapshot),
        );
      }),
    );

  const suggest: WorkRules["Service"]["suggest"] = Effect.fn("WorkRules.suggest")(
    function* (found) {
      if (scanMemorySecrets(found.text).length > 0) return;
      const key = workRuleTextKey(found.text);
      const covered = activeWorkRules(yield* list, found).some(
        (rule) => workRuleTextKey(rule.text) === key || grantsAll(rule, found),
      );
      if (covered) return;
      const topic = workRuleTopic(found.text, found.asks);
      const id = yield* newId;
      const forget = sql`
        DELETE FROM work_rule_suggestions
        WHERE status <> 'never' AND created_at < ${yield* undecidedSince}
      `;
      const add = sql<{ readonly suggestion_id: string }>`
        INSERT INTO work_rule_suggestions (
          suggestion_id,
          status,
          text,
          text_key,
          topic,
          asks_json,
          surface,
          thread_id,
          message_id,
          bot_id,
          bot_task_id,
          created_at
        )
        SELECT
          ${`work-rule-suggestion:${id}`},
          'pending',
          ${found.text},
          ${key},
          ${topic},
          ${encodeAsks(found.asks)},
          ${found.surface},
          ${found.threadId},
          ${found.messageId},
          ${found.botId ?? null},
          ${found.botTaskId ?? null},
          ${yield* isoNow}
        WHERE NOT EXISTS (
          SELECT 1 FROM work_rule_suggestions
          WHERE topic = ${topic} AND status IN ('pending', 'never')
        )
        ON CONFLICT (message_id, text_key) DO NOTHING
        RETURNING suggestion_id
      `;
      const added = yield* Effect.andThen(forget, add).pipe(
        Effect.mapError(failed("Could not keep an instruction for your decision.")),
      );
      if (added.length > 0) yield* notify;
    },
  );

  const insertRule = (rule: Pick<WorkRule, "text" | "scope" | "grants">, id: string, now: string) =>
    sql`
      INSERT INTO work_rules (
        rule_id, text, scope_project_id, code, bots, grants_json, enabled, created_at, updated_at
      )
      VALUES (
        ${id},
        ${rule.text},
        ${rule.scope.projectId},
        ${Number(rule.scope.code)},
        ${Number(rule.scope.bots)},
        ${encodeGrants(rule.grants)},
        1,
        ${now},
        ${now}
      )
    `;

  const decide: WorkRules["Service"]["decide"] = Effect.fn("WorkRules.decide")(function* ({
    decision,
    suggestionId,
  }) {
    if (decision.type === "remember") yield* checkRule(yield* list, decision);
    const ruleId = `work-rule:${yield* newId}`;
    const now = yield* isoNow;
    const status = decision.type === "remember" ? "remembered" : decision.type;
    const decided = yield* Effect.gen(function* () {
      const rows = yield* sql<{ readonly suggestion_id: string }>`
        UPDATE work_rule_suggestions
        SET status = ${status}, decided_at = ${now}
        WHERE suggestion_id = ${suggestionId} AND status = 'pending'
        RETURNING suggestion_id
      `;
      if (rows.length === 0 || decision.type !== "remember") return rows.length > 0;
      yield* insertRule(decision, ruleId, now);
      yield* sql`
        UPDATE work_rules
        SET (surface, thread_id, message_id, bot_id, bot_task_id) = (
          SELECT surface, thread_id, message_id, bot_id, bot_task_id
          FROM work_rule_suggestions
          WHERE suggestion_id = ${suggestionId}
        )
        WHERE rule_id = ${ruleId}
      `;
      return true;
    }).pipe(sql.withTransaction, Effect.mapError(failed("Could not save your decision.")));
    if (!decided) return yield* new WorkRulesError({ message: "This was already decided." });
    yield* notify;
    return {};
  });

  const askAgain: WorkRules["Service"]["askAgain"] = Effect.fn("WorkRules.askAgain")(function* ({
    suggestionId,
  }) {
    yield* sql`
      DELETE FROM work_rule_suggestions
      WHERE suggestion_id = ${suggestionId} AND status = 'never'
    `.pipe(Effect.mapError(failed("Could not save your decision.")));
    yield* notify;
    return {};
  });

  const create: WorkRules["Service"]["create"] = Effect.fn("WorkRules.create")(function* (input) {
    yield* checkRule(yield* list, input);
    const id = `work-rule:${yield* newId}`;
    yield* insertRule(input, id, yield* isoNow).pipe(
      Effect.mapError(failed("Could not save your rule.")),
    );
    yield* notify;
    return {};
  });

  const update: WorkRules["Service"]["update"] = Effect.fn("WorkRules.update")(function* ({
    id,
    ...change
  }) {
    const rules = yield* list;
    const current = rules.find((rule) => rule.id === id);
    if (current === undefined) {
      return yield* new WorkRulesError({ message: "This rule was deleted." });
    }
    const next = { ...current, ...change };
    if (next.enabled) {
      yield* checkRule(
        rules.filter((rule) => rule.id !== id),
        next,
      );
    }
    yield* sql`
      UPDATE work_rules
      SET
        text = ${next.text},
        scope_project_id = ${next.scope.projectId},
        code = ${Number(next.scope.code)},
        bots = ${Number(next.scope.bots)},
        grants_json = ${encodeGrants(next.grants)},
        enabled = ${Number(next.enabled)},
        updated_at = ${yield* isoNow}
      WHERE rule_id = ${id}
    `.pipe(Effect.mapError(failed("Could not save your rule.")));
    yield* notify;
    return {};
  });

  const deleteRule: WorkRules["Service"]["delete"] = Effect.fn("WorkRules.delete")(function* ({
    id,
  }) {
    yield* sql`DELETE FROM work_rules WHERE rule_id = ${id}`.pipe(
      Effect.mapError(failed("Could not delete your rule.")),
    );
    yield* notify;
    return {};
  });

  return WorkRules.of({
    list,
    subscribe,
    suggest,
    decide,
    askAgain,
    create,
    update,
    delete: deleteRule,
  });
});

export const layer = Layer.effect(WorkRules, make);
