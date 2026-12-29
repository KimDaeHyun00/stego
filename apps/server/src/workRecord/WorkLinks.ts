// The links the user handed over themselves, read from their own messages. No page is ever opened
// for it: names, kinds and what a link is for come from the conversation alone.
import {
  LIVE_SWARM_OWNER,
  LiveSwarmId,
  WorkLinkId,
  WorkRecordError,
  type WorkLink,
  type WorkLinkKind,
  type WorkLinkSource,
  type WorkLinksListInput,
  type WorkLinksListResult,
  type WorkLinksUpdateInput,
  type WorkLinksUpdateResult,
  type WorkSurface,
} from "@stego-dev/contracts";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import { describeWorkLink, extractWorkLinks } from "@stego-dev/shared/workLinks";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { OWNER_TASK_CONDITION } from "../bots/ownerTask.ts";
import { redactMemorySecrets } from "../memory/ProjectMemoryService.ts";
import { OWN_MESSAGE_CONDITION, OWN_THREAD_CONDITION } from "./ownMessage.ts";
import * as WorkNotes from "./WorkNotes.ts";
import { LinkNote, linkNoteAt, linkNotesPrompt } from "./workNoteText.ts";
import {
  WORK_SOURCE_COLUMNS,
  WORK_SOURCE_JOINS,
  workSourceOf,
  type WorkSourceRow,
} from "./workSource.ts";

export class WorkLinks extends Context.Service<
  WorkLinks,
  {
    /** Reads what was written since the last call first, so a link just sent is there. */
    readonly list: (
      input: WorkLinksListInput,
    ) => Effect.Effect<WorkLinksListResult, WorkRecordError>;
    readonly update: (
      input: WorkLinksUpdateInput,
    ) => Effect.Effect<typeof WorkLinksUpdateResult.Type, WorkRecordError>;
  }
>()("stego/workRecord/WorkLinks") {}

const BATCH_SIZE = 500;
/** Writers may commit out of order. Reading this far back again costs little: rows repeat. */
const REREAD_MINUTES = 5;
const ANSWER_READ_LENGTH = 20_000;

/** Where the user writes. A swarm belongs to a bot, and has a board of its own. */
type WrittenIn = WorkSurface | "swarm";

/** Something the user wrote that holds at least one address. */
interface WrittenRow {
  readonly source_id: string;
  readonly thread_id: string | null;
  readonly run_id: string | null;
  readonly bot_id: string | null;
  readonly swarm_id: string | null;
  readonly text: string;
  readonly given_at: string;
  readonly read_at: string;
}

interface AnsweredRow {
  readonly link_id: string;
  readonly source_id: string;
  readonly url_key: string;
  readonly url: string;
  readonly name: string;
  readonly text: string | null;
  readonly answer: string | null;
}

/** What the user made of a link in the list itself. */
interface LinkRow {
  readonly link_id: string;
  readonly own_name: string | null;
  readonly own_about: string | null;
  readonly own_kind: WorkLinkKind | null;
  readonly hidden: number;
}

/** What one conversation said about a link. */
interface SourceRow extends WorkSourceRow {
  readonly link_id: string;
  readonly source_id: string;
  readonly swarm_id: string | null;
  readonly url: string;
  readonly name: string;
  readonly kind: WorkLinkKind;
  readonly excerpt: string;
  readonly about: string | null;
  readonly given_at: string;
  readonly answer_read: number;
  readonly note_json: string | null;
}

const decodeNote = Schema.decodeUnknownOption(Schema.fromJsonString(LinkNote));
/** `null` says that the model had nothing to say, so it is not asked again. */
const encodeNote = Schema.encodeSync(Schema.fromJsonString(Schema.NullOr(LinkNote)));

const noteOf = (row: SourceRow): LinkNote | undefined =>
  Option.getOrUndefined(decodeNote(row.note_json));

const failed = (message: string) => (cause: unknown) => new WorkRecordError({ message, cause });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const readingUp = yield* Semaphore.make(1);
  const notes = yield* WorkNotes.WorkNotes;

  /** What the user wrote after a point, oldest first. */
  const writtenSince = {
    code: (readAt: string, readId: string) => sql<WrittenRow>`
      SELECT
        messages.message_id AS source_id,
        messages.thread_id,
        messages.run_id,
        NULL AS bot_id,
        NULL AS swarm_id,
        json_extract(messages.payload_json, '$.text') AS text,
        messages.created_at AS given_at,
        messages.updated_at AS read_at
      FROM orchestration_v2_projection_messages AS messages
      JOIN orchestration_v2_projection_threads AS thread
        ON thread.thread_id = messages.thread_id
      WHERE messages.role = 'user'
        AND (messages.updated_at, messages.message_id) > (${readAt}, ${readId})
        AND instr(messages.payload_json, '://') > 0
        AND ${sql.literal(OWN_MESSAGE_CONDITION)}
        AND ${sql.literal(OWN_THREAD_CONDITION)}
      ORDER BY messages.updated_at, messages.message_id
      LIMIT ${BATCH_SIZE}
    `,
    bot: (readAt: string, readId: string) => sql<WrittenRow>`
      SELECT
        task.task_id AS source_id,
        task.thread_id,
        NULL AS run_id,
        task.bot_id,
        NULL AS swarm_id,
        task.prompt AS text,
        task.created_at AS given_at,
        task.created_at AS read_at
      FROM bot_tasks AS task
      JOIN bots AS bot ON bot.bot_id = task.bot_id
      WHERE (task.created_at, task.task_id) > (${readAt}, ${readId})
        AND instr(task.prompt, '://') > 0
        AND bot.deleted_at IS NULL
        AND ${sql.literal(OWNER_TASK_CONDITION)}
      ORDER BY task.created_at, task.task_id
      LIMIT ${BATCH_SIZE}
    `,
    // The goal is the first post, in the bot's words when a bot began the swarm.
    swarm: (readAt: string, readId: string) => sql<WrittenRow>`
      SELECT *
      FROM (
        SELECT
          post.swarm_id || '#' || post.row_id AS source_id,
          NULL AS thread_id,
          NULL AS run_id,
          swarm.bot_id,
          swarm.swarm_id,
          json_extract(post.payload_json, '$.body') AS text,
          json_extract(post.payload_json, '$.createdAt') AS given_at,
          json_extract(post.payload_json, '$.createdAt') AS read_at
        FROM live_swarm_rows AS post
        JOIN live_swarms AS swarm ON swarm.swarm_id = post.swarm_id
        JOIN bots AS bot ON bot.bot_id = swarm.bot_id
        WHERE post.kind = 'post'
          AND instr(post.payload_json, '://') > 0
          AND json_extract(post.payload_json, '$.from') = ${LIVE_SWARM_OWNER}
          AND (
            json_extract(post.payload_json, '$.kind') <> 'goal'
            OR json_extract(swarm.payload_json, '$.byBot') = 0
          )
          AND bot.deleted_at IS NULL
      )
      WHERE (read_at, source_id) > (${readAt}, ${readId})
      ORDER BY read_at, source_id
      LIMIT ${BATCH_SIZE}
    `,
  };

  const keep = Effect.fnUntraced(function* (from: WrittenIn, row: WrittenRow) {
    for (const link of extractWorkLinks(row.text)) {
      yield* sql`
        INSERT INTO work_links (link_id, url_key)
        VALUES (${`work-link:${yield* random.uuidV4()}`}, ${link.key})
        ON CONFLICT (url_key) DO NOTHING
      `;
      yield* sql`
        INSERT INTO work_link_sources (
          link_id,
          source_id,
          surface,
          thread_id,
          run_id,
          bot_id,
          swarm_id,
          url,
          name,
          kind,
          excerpt,
          given_at,
          answer_read
        )
        SELECT
          link_id,
          ${row.source_id},
          ${from === "swarm" ? "bot" : from},
          ${row.thread_id},
          ${row.run_id},
          ${row.bot_id},
          ${row.swarm_id},
          ${link.url},
          ${link.name},
          ${link.kind},
          ${redactMemorySecrets(link.excerpt).text},
          ${row.given_at},
          0
        FROM work_links
        WHERE url_key = ${link.key}
        ON CONFLICT (link_id, source_id) DO NOTHING
      `;
    }
  });

  const readUp = Effect.fn("WorkLinks.readUp")(function* (from: WrittenIn) {
    const cursors = yield* sql<{ readonly read_at: string }>`
      SELECT read_at FROM work_link_cursors WHERE written_in = ${from}
    `.pipe(NodeSqliteClient.readOnly);
    let readAt =
      cursors[0] === undefined
        ? ""
        : DateTime.formatIso(
            DateTime.subtract(DateTime.makeUnsafe(cursors[0].read_at), { minutes: REREAD_MINUTES }),
          );
    let readId = "";
    while (true) {
      const rows = yield* writtenSince[from](readAt, readId).pipe(NodeSqliteClient.readOnly);
      const last = rows.at(-1);
      if (last === undefined) return;
      readAt = last.read_at;
      readId = last.source_id;
      yield* Effect.forEach(rows, (row) => keep(from, row), { discard: true }).pipe(
        Effect.andThen(sql`
          INSERT INTO work_link_cursors (written_in, read_at) VALUES (${from}, ${readAt})
          ON CONFLICT (written_in) DO UPDATE SET read_at = excluded.read_at
        `),
        sql.withTransaction,
      );
      if (rows.length < BATCH_SIZE) return;
    }
  });

  /** The message each of these links was given in, and what was answered to it. */
  const conversationsOf = (sources: Statement.Fragment) =>
    sql<AnsweredRow>`
      SELECT
        source.link_id,
        source.source_id,
        link.url_key,
        source.url,
        source.name,
        CASE
          WHEN source.swarm_id IS NOT NULL THEN (
            SELECT json_extract(post.payload_json, '$.body')
            FROM live_swarm_rows AS post
            WHERE post.swarm_id = source.swarm_id
              AND source.source_id = post.swarm_id || '#' || post.row_id
              AND post.kind = 'post'
          )
          WHEN source.surface = 'bot' THEN (
            SELECT task.prompt FROM bot_tasks AS task WHERE task.task_id = source.source_id
          )
          ELSE (
            SELECT json_extract(message.payload_json, '$.text')
            FROM orchestration_v2_projection_messages AS message
            WHERE message.message_id = source.source_id
          )
        END AS text,
        CASE
          WHEN source.swarm_id IS NOT NULL THEN (
            SELECT COALESCE(
              json_extract(swarm.payload_json, '$.report'),
              json_extract(swarm.payload_json, '$.summary')
            )
            FROM live_swarms AS swarm
            WHERE swarm.swarm_id = source.swarm_id
          )
          WHEN source.surface = 'bot' THEN (
            SELECT COALESCE(task.reply_excerpt, json_extract(task.outcome_detail_json, '$.summary'))
            FROM bot_tasks AS task
            WHERE task.task_id = source.source_id
          )
          ELSE (
            SELECT substr(json_extract(answer.payload_json, '$.text'), 1, ${ANSWER_READ_LENGTH})
            FROM orchestration_v2_projection_messages AS answer
            WHERE answer.run_id = source.run_id AND answer.role = 'assistant'
            ORDER BY answer.created_at DESC, answer.message_id DESC
            LIMIT 1
          )
        END AS answer
      FROM work_link_sources AS source
      JOIN work_links AS link ON link.link_id = source.link_id
      WHERE ${sources}
      ORDER BY source.given_at
    `.pipe(NodeSqliteClient.readOnly);

  /** Asks the finished answers what each link is for. An answer is read once, whatever it says. */
  const describe = Effect.fn("WorkLinks.describe")(function* () {
    const rows = yield* conversationsOf(sql`
      source.answer_read = 0
        AND CASE
          WHEN source.swarm_id IS NOT NULL THEN EXISTS (
            SELECT 1 FROM live_swarms AS swarm
            WHERE swarm.swarm_id = source.swarm_id AND swarm.status IN ('done', 'failed')
          )
          WHEN source.surface = 'bot' THEN EXISTS (
            SELECT 1 FROM bot_tasks AS task
            WHERE task.task_id = source.source_id AND task.status IN ('done', 'failed', 'cancelled')
          )
          ELSE EXISTS (
            SELECT 1 FROM orchestration_v2_projection_runs AS run
            WHERE run.run_id = source.run_id
              AND run.status IN ('completed', 'failed', 'interrupted', 'cancelled', 'rolled_back')
          )
        END
    `);
    if (rows.length === 0) return;
    yield* Effect.forEach(
      rows,
      ({ answer, link_id, name, source_id, url_key }) => sql`
        UPDATE work_link_sources
        SET
          about = ${answer === null ? null : describeWorkLink(answer, { key: url_key, name })},
          answer_read = 1
        WHERE link_id = ${link_id} AND source_id = ${source_id}
      `,
      { discard: true },
    ).pipe(sql.withTransaction);
  });

  /** Has a note written for each of these that was answered and has none. */
  const note = Effect.fnUntraced(function* (sources: ReadonlyArray<SourceRow>) {
    const unwritten = sources.filter((row) => row.answer_read === 1 && row.note_json === null);
    if (unwritten.length === 0) return;
    const wanted = new Set(unwritten.map((row) => `${row.link_id} ${row.source_id}`));
    const rows = yield* conversationsOf(
      sql.in("source.link_id", [...new Set(unwritten.map((row) => row.link_id))]),
    );
    yield* notes.write({
      entries: rows
        .map((row) => ({ ...row, id: `${row.link_id} ${row.source_id}` }))
        .filter((row) => wanted.has(row.id)),
      promptFor: (entries) =>
        linkNotesPrompt(
          entries.map(({ answer, text, url }) => {
            // The address is cleaned, so it is looked for by the part that says which page it is.
            const page = url.replace(/^https?:\/\//, "").replace(/[?#].*$|\/$/, "");
            const words = text ?? "";
            const at = Math.max(0, words.indexOf(page));
            return {
              url,
              before: words.slice(0, at),
              after: words.slice(at + page.length),
              answer,
            };
          }),
        ),
      keep: (entries, written) =>
        Effect.forEach(
          entries,
          ({ link_id, source_id }, index) => sql`
            UPDATE work_link_sources
            SET note_json = ${encodeNote(linkNoteAt(written.notes, index))}
            WHERE link_id = ${link_id} AND source_id = ${source_id}
          `,
          { discard: true },
        ).pipe(sql.withTransaction),
    });
  });

  const list: WorkLinks["Service"]["list"] = Effect.fn("WorkLinks.list")(
    function* (input) {
      yield* Effect.forEach(["code", "bot", "swarm"] as const, readUp, { discard: true }).pipe(
        Effect.andThen(describe()),
        readingUp.withPermits(1),
      );
      const [links, sources] = yield* Effect.all([
        sql<LinkRow>`
          SELECT link_id, own_name, own_about, own_kind, hidden_at IS NOT NULL AS hidden
          FROM work_links
        `,
        sql<SourceRow>`
          SELECT
            row.link_id,
            row.source_id,
            row.url,
            row.name,
            row.kind,
            row.excerpt,
            row.about,
            row.given_at,
            row.answer_read,
            row.note_json,
            row.swarm_id,
            ${sql.literal(WORK_SOURCE_COLUMNS)}
          FROM (
            SELECT
              *,
              CASE WHEN surface = 'code' THEN source_id END AS message_id,
              CASE WHEN surface = 'bot' AND swarm_id IS NULL THEN source_id END AS bot_task_id
            FROM work_link_sources
          ) AS row
          ${sql.literal(WORK_SOURCE_JOINS)}
          ORDER BY row.given_at DESC, row.source_id
        `,
      ]).pipe(NodeSqliteClient.readOnly);
      const givenOf = new Map<
        string,
        { readonly rows: Array<SourceRow>; readonly sources: Array<WorkLinkSource> }
      >();
      for (const row of sources) {
        const source = workSourceOf(row);
        // A deleted conversation takes what was only said there along.
        if (source === null) continue;
        const given = givenOf.get(row.link_id) ?? { rows: [], sources: [] };
        givenOf.set(row.link_id, given);
        given.rows.push(row);
        const purpose = noteOf(row)?.purpose;
        given.sources.push({
          ...source,
          ...(row.swarm_id === null ? {} : { swarmId: LiveSwarmId.make(row.swarm_id) }),
          givenAt: row.given_at,
          excerpt: row.excerpt,
          ...(purpose ? { purpose } : {}),
        });
      }
      const words = (input.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      let hiddenCount = 0;
      const found = links.flatMap((link): ReadonlyArray<WorkLink> => {
        const given = givenOf.get(link.link_id);
        // The first time a link is given is when it is introduced.
        const first = given?.rows.at(-1);
        if (given === undefined || first === undefined) return [];
        if (link.hidden === 1) hiddenCount += 1;
        const { url } = first;
        const written = given.rows.map(noteOf).findLast((note) => note !== undefined);
        const name = link.own_name ?? written?.name ?? first.name;
        const kind = link.own_kind ?? first.kind;
        const about =
          link.own_about ?? (written ?? given.rows.findLast((row) => row.about !== null))?.about;
        const text = [
          name,
          about,
          url,
          ...given.sources.flatMap((source) => [source.title, source.excerpt, source.purpose]),
        ]
          .join("\n")
          .toLowerCase();
        if (
          (link.hidden === 1) !== (input.hidden === true) ||
          (input.kind !== undefined && kind !== input.kind) ||
          (input.surface !== undefined &&
            !given.sources.some((source) => source.surface === input.surface)) ||
          !words.every((word) => text.includes(word))
        ) {
          return [];
        }
        const id = WorkLinkId.make(link.link_id);
        return [{ id, url, name, about: about || null, kind, sources: given.sources }];
      });
      const shown = found
        .toSorted((left, right) =>
          right.sources[0]!.givenAt.localeCompare(left.sources[0]!.givenAt),
        )
        .slice(0, input.limit);
      yield* note(shown.flatMap((link) => givenOf.get(link.id)?.rows ?? []));
      return {
        links: shown,
        total: found.length,
        hiddenCount,
        ...((yield* notes.isWriting) ? { tidying: true } : {}),
      };
    },
    Effect.mapError(failed("Could not read your links.")),
  );

  const update: WorkLinks["Service"]["update"] = Effect.fn("WorkLinks.update")(
    function* (input) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        UPDATE work_links
        SET
          own_name = COALESCE(${input.name ?? null}, own_name),
          own_about = COALESCE(${input.about?.trim() ?? null}, own_about),
          own_kind = COALESCE(${input.kind ?? null}, own_kind),
          hidden_at = CASE ${input.hidden === undefined ? null : Number(input.hidden)}
            WHEN 1 THEN COALESCE(hidden_at, ${now})
            WHEN 0 THEN NULL
            ELSE hidden_at
          END
        WHERE link_id = ${input.id}
      `;
      return {};
    },
    Effect.mapError(failed("Could not save this link.")),
  );

  return WorkLinks.of({ list, update });
});

export const layer = Layer.effect(WorkLinks, make);
