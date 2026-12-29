import { assert, it } from "@effect/vitest";
import { GuestMessageId, type WorkLinksListInput } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as LiveSwarmStore from "../swarm/LiveSwarmStore.ts";
import * as WorkLinks from "./WorkLinks.ts";
import * as WorkNotes from "./WorkNotes.ts";
import * as WorkRecordTestkit from "./workRecord.testkit.ts";

const layerWith = (answer?: (prompt: string) => unknown) =>
  WorkLinks.layer.pipe(
    Layer.provideMerge(WorkRecordTestkit.layerNotes(answer)),
    Layer.provideMerge(WorkRecordTestkit.layer),
  );
const layer = layerWith();

const guest = {
  guestMessageId: GuestMessageId.make("guest-message"),
  name: "Kim",
  text: "See https://guest.example.com",
};

const list = (input: Partial<WorkLinksListInput> = {}) =>
  Effect.flatMap(WorkLinks.WorkLinks, (links) => links.list({ limit: 60, ...input }));

it.effect("keeps one entry for a link given twice, with each place it was given", () =>
  Effect.gen(function* () {
    const { bot, session, task, turn } = yield* WorkRecordTestkit.makeConversations;
    const threadId = yield* session("design");
    yield* turn({
      threadId,
      id: "ask",
      ordinal: 1,
      minute: 1,
      text: "https://github.com/acme/motion?utm_source=x 이걸로 전환 효과 만들어줘",
      status: "completed",
      answer: "- acme/motion: a small animation library for React.\n\nThe menu slides in now.",
    });
    yield* bot("bot:ada", "Ada");
    yield* task({
      id: "task:again",
      botId: "bot:ada",
      minute: 9,
      prompt: "Watch https://www.github.com/acme/motion/ for releases",
      status: "active",
    });
    const { links, total } = yield* list();
    assert.strictEqual(total, 1);
    assert.deepInclude(links[0], {
      name: "acme/motion",
      kind: "repository",
      url: "https://github.com/acme/motion",
    });
    assert.include(links[0]!.about, "a small animation library for React");
    assert.deepEqual(
      links[0]!.sources.map(({ excerpt, surface, title }) => [surface, title, excerpt]),
      [
        ["bot", "Ada", "Watch for releases"],
        ["code", "Session design", "이걸로 전환 효과 만들어줘"],
      ],
    );
    assert.lengthOf((yield* list({ search: "전환 motion", surface: "bot" })).links, 1);
    assert.lengthOf((yield* list({ kind: "docs" })).links, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps the user's own words and hiding when the link comes up again", () =>
  Effect.gen(function* () {
    const { session, turn } = yield* WorkRecordTestkit.makeConversations;
    const links = yield* WorkLinks.WorkLinks;
    const threadId = yield* session("docs");
    const again = { threadId, status: "completed" } as const;
    const url = "https://docs.example.com/guides/search";
    yield* turn({ ...again, id: "one", ordinal: 1, minute: 1, text: `Read ${url}` });
    const { id } = (yield* list()).links[0]!;
    yield* links.update({ id, name: "Search guide", about: "How our search ranks", hidden: true });
    yield* turn({ ...again, id: "two", ordinal: 2, minute: 30, text: `Again: ${url}` });

    assert.deepInclude(yield* list(), { links: [], total: 0, hiddenCount: 1 });
    const hidden = (yield* list({ hidden: true })).links[0]!;
    assert.deepInclude(hidden, { name: "Search guide", about: "How our search ranks" });
    assert.lengthOf(hidden.sources, 2);
    yield* links.update({ id, hidden: false });
    assert.lengthOf((yield* list()).links, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("forgets what a deleted conversation said about a link another one still has", () =>
  Effect.gen(function* () {
    const { deleteSession, session, turn } = yield* WorkRecordTestkit.makeConversations;
    const sql = yield* SqlClient.SqlClient;
    const gone = yield* session("gone");
    const kept = yield* session("kept");
    const url = "https://github.com/acme/motion";
    yield* turn({
      threadId: gone,
      id: "gone",
      ordinal: 1,
      minute: 1,
      text: `Secret plan: ${url} and https://only.example.com/plan`,
      status: "completed",
      answer: "- acme/motion: the library for the secret launch.",
    });
    yield* turn({
      threadId: kept,
      id: "kept",
      ordinal: 1,
      minute: 2,
      text: `Use ${url} here`,
      status: "completed",
      answer: "- acme/motion: a small animation library.",
    });
    assert.strictEqual((yield* list()).total, 2);
    yield* deleteSession(gone);

    const { links } = yield* list();
    assert.lengthOf(links, 1);
    assert.include(links[0]!.about, "a small animation library");
    assert.lengthOf(links[0]!.sources, 1);
    assert.deepEqual(yield* sql`SELECT url_key FROM work_links WHERE url_key LIKE '%only%'`, []);
    assert.deepEqual(yield* sql`SELECT url FROM work_link_sources WHERE thread_id = ${gone}`, []);
  }).pipe(Effect.provide(layer)),
);

it.effect("finds what the user wrote to a swarm, until the swarm is deleted", () =>
  Effect.gen(function* () {
    const { bot, swarm } = yield* WorkRecordTestkit.makeConversations;
    yield* bot("bot:ada", "Ada");
    const own = yield* swarm({
      id: "swarm:own",
      botId: "bot:ada",
      minute: 1,
      goal: "Port https://github.com/acme/motion to Vue",
      posts: [
        { from: "owner", body: "Follow https://docs.example.com/porting too" },
        { from: "lead", body: "I read https://agent.example.com" },
      ],
      report: "- acme/motion: a small animation library, now with Vue bindings.",
    });
    yield* swarm({
      id: "swarm:bot",
      botId: "bot:ada",
      minute: 2,
      goal: "Compare https://bot.example.com",
      byBot: true,
    });
    const { links } = yield* list({ surface: "bot" });
    assert.sameMembers(
      links.map((link) => link.url),
      ["https://docs.example.com/porting", "https://github.com/acme/motion"],
    );
    const motion = links.find((link) => link.kind === "repository");
    assert.include(motion?.about, "a small animation library");
    assert.deepInclude(motion?.sources[0], { surface: "bot", title: "Ada", swarmId: own });
    assert.notProperty(motion?.sources[0], "botTaskId");

    yield* (yield* LiveSwarmStore.LiveSwarmStore).remove(own);
    assert.strictEqual((yield* list()).total, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("leaves out what others wrote, secrets, and conversations that were deleted", () =>
  Effect.gen(function* () {
    const { session, turn } = yield* WorkRecordTestkit.makeConversations;
    const sql = yield* SqlClient.SqlClient;
    const threadId = yield* session("mixed");
    const turnOf = { threadId, status: "completed" } as const;
    yield* turn({
      ...turnOf,
      id: "guest",
      ordinal: 1,
      minute: 1,
      text: "See https://guest.example.com",
      message: { context: { version: 1, records: [], guest } },
    });
    yield* turn({
      ...turnOf,
      id: "agent",
      ordinal: 2,
      minute: 2,
      text: "See https://agent.example.com",
      message: { createdBy: "agent" },
      answer: "I read https://answer.example.com too.",
    });
    yield* turn({
      ...turnOf,
      id: "own",
      ordinal: 3,
      minute: 3,
      text: "Use https://ann:hunter2@api.example.com/v1?token=abc123&page=2",
    });
    assert.deepEqual(
      (yield* list()).links.map((link) => link.url),
      ["https://api.example.com/v1?page=2"],
    );
    yield* sql`
      UPDATE orchestration_v2_projection_threads SET deleted_at = '2026-12-21T00:00:00.000Z'
    `;
    assert.strictEqual((yield* list()).total, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "says what a link is and why it was given, in the user's own words where they wrote any",
  () =>
    Effect.gen(function* () {
      const { session, turn } = yield* WorkRecordTestkit.makeConversations;
      const written = yield* (yield* WorkNotes.WorkNotes).subscribe;
      yield* turn({
        threadId: yield* session("design"),
        id: "ask",
        ordinal: 1,
        minute: 1,
        text: "참고해줘 [23시간](https://x.com/ada/status/2136193758953976207) 움직임은 세 단계면 충분하다",
        status: "completed",
        answer: "세 단계로 줄였습니다.",
      });
      const before = yield* list();
      assert.isTrue(before.tidying);
      assert.strictEqual(before.links[0]!.name, "@ada · X");
      yield* Stream.runHead(written);

      const { links, tidying } = yield* list();
      assert.isUndefined(tidying);
      assert.deepInclude(links[0], { name: "Ada의 모션 글", about: "움직임을 세 단계로" });
      assert.strictEqual(links[0]!.sources[0]!.purpose, "모션 참고");
      yield* (yield* WorkLinks.WorkLinks).update({ id: links[0]!.id, name: "모션 원칙" });
      assert.strictEqual((yield* list()).links[0]!.name, "모션 원칙");
    }).pipe(
      Effect.provide(
        layerWith((prompt) =>
          // The words beside the link reach the model on the side they stood on.
          /<before>\s*참고해줘[^<]*<\/before>\s*<after>[^<]*세 단계면 충분하다/.test(prompt)
            ? {
                notes: [
                  {
                    entry: 1,
                    name: "Ada의 모션 글",
                    about: "움직임을 세 단계로",
                    purpose: "모션 참고",
                  },
                ],
              }
            : undefined,
        ),
      ),
      Effect.scoped,
    ),
);
