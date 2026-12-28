import { assert, it } from "@effect/vitest";
import { ScheduledTaskId } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkRecordTestkit from "../workRecord/workRecord.testkit.ts";
import * as WorkRuleReactor from "./WorkRuleReactor.ts";
import * as WorkRules from "./WorkRules.ts";

const layerWith = (settings: Parameters<typeof ServerSettings.layerTest>[0] = {}) =>
  WorkRuleReactor.layer.pipe(
    Layer.provideMerge(WorkRules.layer),
    Layer.provide(ProviderRegistryMock.layer()),
    Layer.provide(ServerSettings.layerTest(settings)),
    Layer.provideMerge(WorkRecordTestkit.layer),
  );

const ASK = "로그인 고쳐줘. 앞으로는 답변을 한국어로 짧게 해줘";

/** Hands every message written so far to the reactor, and returns what then waits for the user. */
const suggested = Effect.gen(function* () {
  const sink = yield* EventSink.EventSinkV2;
  const reactor = yield* WorkRuleReactor.WorkRuleReactor;
  const throughSequence = yield* sink.latestSequence();
  yield* sink
    .stream({ eventType: "message.updated", throughSequence })
    .pipe(Stream.runForEach(({ event }) => reactor.handle(event)));
  const { suggestions } = yield* Effect.map(
    Stream.runHead((yield* WorkRules.WorkRules).subscribe()),
    Option.getOrThrow,
  );
  return suggestions.map(({ source, text }) => [source?.surface, source?.title, text]);
});

it.effect("asks about a standing instruction the user wrote, in a session or to a bot", () =>
  Effect.gen(function* () {
    const { bot, session, task, turn } = yield* WorkRecordTestkit.makeConversations;
    const sql = yield* SqlClient.SqlClient;
    const asked = { minute: 1, status: "completed" } as const;
    yield* turn({ ...asked, threadId: yield* session("own"), id: "own", ordinal: 1, text: ASK });
    yield* bot("bot:ada", "Ada");
    const threadId = yield* session("ada", { botId: "bot:ada" as never });
    const tell = Effect.fnUntraced(function* (
      ordinal: number,
      id: string,
      text: string,
      row: Record<string, string> = {},
    ) {
      const status = "done";
      yield* task({ id: `task:${id}`, botId: "bot:ada", minute: 2, prompt: text, status, row });
      yield* turn({ ...asked, threadId, id, ordinal, text });
      yield* sql`INSERT INTO bot_task_inputs ${sql.insert({
        message_id: `message:${id}`,
        task_id: `task:${id}`,
        phase: "execute",
        rendered_input: text,
        created_at: "2026-12-20T09:02:00.000Z",
      })}`;
    });
    yield* tell(1, "told", "앞으로는 커밋 전에 테스트 돌려줘");
    yield* tell(2, "routine", "앞으로는 매일 커밋을 요약해줘", { routine_id: "routine:daily" });
    assert.sameDeepMembers(yield* suggested, [
      ["code", "Session own", "앞으로는 답변을 한국어로 짧게 해줘"],
      ["bot", "Ada", "앞으로는 커밋 전에 테스트 돌려줘"],
    ]);
  }).pipe(Effect.provide(layerWith())),
);

it.effect("stays quiet for messages the user did not write, and when they turned it off", () =>
  Effect.gen(function* () {
    const { session, turn } = yield* WorkRecordTestkit.makeConversations;
    const threadId = yield* session("own");
    const again = { threadId, minute: 1, status: "completed", text: ASK } as const;
    yield* turn({ ...again, id: "agent", ordinal: 1, message: { createdBy: "agent" } });
    yield* turn({
      ...again,
      id: "scheduled",
      ordinal: 2,
      message: { scheduledTaskId: ScheduledTaskId.make("schedule:daily") },
    });
    assert.deepEqual(yield* suggested.pipe(Effect.provide(layerWith())), []);
    yield* turn({ ...again, id: "own", ordinal: 3 });
    assert.deepEqual(yield* suggested, []);
  }).pipe(Effect.provide(layerWith({ workRuleSuggestionsEnabled: false }))),
);
