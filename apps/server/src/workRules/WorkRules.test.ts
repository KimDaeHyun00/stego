import { assert, it } from "@effect/vitest";
import {
  MessageId,
  NO_WORK_RULE_GRANTS,
  type WorkRuleAsks,
  type WorkRulesDecideInput,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as WorkRecordTestkit from "../workRecord/workRecord.testkit.ts";
import * as WorkRules from "./WorkRules.ts";

const layer = WorkRules.layer.pipe(Layer.provideMerge(WorkRecordTestkit.layer));

const NOTHING_ASKED: WorkRuleAsks = {
  skills: [],
  model: null,
  unknownModel: null,
  effort: null,
  delegation: false,
  swarm: false,
};
const everywhere = { projectId: null, code: true, bots: true };

const setup = Effect.gen(function* () {
  const rules = yield* WorkRules.WorkRules;
  const { deleteSession, session } = yield* WorkRecordTestkit.makeConversations;
  const threadId = yield* session("preferences");
  let said = 0;
  const say = (text: string, asks: Partial<WorkRuleAsks> = {}) =>
    rules.suggest({
      text,
      asks: { ...NOTHING_ASKED, ...asks },
      surface: "code",
      projectId: WorkRecordTestkit.projectId,
      threadId,
      messageId: MessageId.make(`message:${++said}`),
    });
  const look = Effect.map(Stream.runHead(rules.subscribe()), Option.getOrThrow);
  const decide = (decision: WorkRulesDecideInput["decision"]) =>
    Effect.flatMap(look, ({ suggestions }) =>
      rules.decide({ suggestionId: suggestions[0]!.id, decision }),
    );
  return { rules, say, look, decide, deleteSession: deleteSession(threadId) };
});

it.effect("makes a rule only of what the user chose to remember", () =>
  Effect.gen(function* () {
    const { decide, look, rules, say } = yield* setup;
    yield* say("앞으로는 병렬로 나눠서 해줘", { delegation: true });
    assert.deepEqual(yield* rules.list, []);
    yield* decide({ type: "once" });
    assert.deepInclude(yield* look, { rules: [], suggestions: [], declined: [] });

    yield* say("앞으로는 병렬로 나눠서 해줘", { delegation: true });
    // The words ask for helpers; the user left that switch off.
    yield* decide({
      type: "remember",
      text: "큰 작업은 나눠서 해줘",
      scope: everywhere,
      grants: NO_WORK_RULE_GRANTS,
    });
    const [rule] = yield* rules.list;
    assert.deepInclude(rule, {
      text: "큰 작업은 나눠서 해줘",
      scope: everywhere,
      grants: NO_WORK_RULE_GRANTS,
      enabled: true,
    });
    assert.deepInclude(rule!.source, { surface: "code", title: "Session preferences" });
  }).pipe(Effect.provide(layer)),
);

it.effect("stops asking about a declined subject until the user takes that back", () =>
  Effect.gen(function* () {
    const { decide, look, rules, say } = yield* setup;
    yield* say("앞으로 그릴미 스킬 써줘", { skills: ["grill-me"] });
    yield* decide({ type: "never" });
    yield* say("다음부터는 꼭 그릴미 스킬로 물어봐줘", { skills: ["grill-me"] });
    const { declined, suggestions } = yield* look;
    assert.deepEqual(suggestions, []);
    yield* rules.askAgain({ suggestionId: declined[0]!.id });
    yield* say("다음부터는 꼭 그릴미 스킬로 물어봐줘", { skills: ["grill-me"] });
    assert.lengthOf((yield* look).suggestions, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps what the user decided when the conversation is deleted, and nothing else", () =>
  Effect.gen(function* () {
    const { decide, deleteSession, look, say } = yield* setup;
    const sql = yield* SqlClient.SqlClient;
    yield* say("앞으로는 병렬로 나눠서 해줘", { delegation: true });
    yield* decide({
      type: "remember",
      text: "큰 작업은 나눠서 해줘",
      scope: everywhere,
      grants: NO_WORK_RULE_GRANTS,
    });
    yield* say("앞으로 그릴미 스킬 써줘", { skills: ["grill-me"] });
    yield* decide({ type: "never" });
    yield* say("다음부터는 스웜으로 해줘", { swarm: true });
    yield* deleteSession;

    const { declined, rules, suggestions } = yield* look;
    assert.deepEqual([rules.length, declined.length, suggestions.length], [1, 1, 0]);
    assert.isNull(rules[0]!.source);
    assert.deepEqual(yield* sql`SELECT status FROM work_rule_suggestions`, [{ status: "never" }]);
  }).pipe(Effect.provide(layer)),
);

it.effect("refuses a rule with a secret or past what one message can carry", () =>
  Effect.gen(function* () {
    const { rules } = yield* setup;
    const rule = { scope: everywhere, grants: NO_WORK_RULE_GRANTS };
    const secret = `Use the key sk-ant-api03-${"a1B2".repeat(12)}`;
    assert.match(
      (yield* Effect.flip(rules.create({ ...rule, text: secret }))).message,
      /password or key/,
    );
    yield* Effect.forEach(Array.from({ length: 7 }), (_, index) =>
      rules.create({ ...rule, text: `${index} ${"a".repeat(398)}` }),
    );
    const long = { ...rule, text: "b".repeat(400) };
    assert.match((yield* Effect.flip(rules.create(long))).message, /too long together/);
    // A rule that is off takes no room, and turning one off is the way out.
    const [first] = yield* rules.list;
    yield* rules.update({ id: first!.id, enabled: false });
    yield* rules.create(long);
    assert.match(
      (yield* Effect.flip(rules.update({ id: first!.id, enabled: true }))).message,
      /too long together/,
    );
  }).pipe(Effect.provide(layer)),
);
