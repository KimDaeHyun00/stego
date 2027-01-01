import { assert, it } from "@effect/vitest";
import { ProjectId } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  BotGuardrailService,
  extractGuardrailLessons,
  isPassingFailure,
  layer as BotGuardrailServiceLayer,
  layerTest as BotGuardrailServiceLayerTest,
  makeBotGuardrailService,
  selectGuardrailNotes,
  type GuardrailLesson,
  type GuardrailTaskRow,
} from "./BotGuardrailService.ts";

const NOW_ISO = "2026-12-20T12:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeRow(overrides: Partial<GuardrailTaskRow>): GuardrailTaskRow {
  return {
    task_id: "bot-task:default",
    kind: "task",
    status: "done",
    prompt: "default prompt",
    outcome: "verified",
    outcome_detail_json: null,
    failure_detail: null,
    review_for_task_id: null,
    reviewed_prompt: null,
    recorded_at: NOW_ISO,
    ...overrides,
  };
}

it.effect(
  "extractGuardrailLessons extracts review rejections, remaining risks, and actionable failures while filtering transient noise",
  () =>
    Effect.sync(() => {
      const rows: ReadonlyArray<GuardrailTaskRow> = [
        // 1. Review rejection with summary + remainingRisks -> extracted as review.
        makeRow({
          task_id: "bot-task:review-1",
          kind: "review",
          status: "done",
          outcome: "failed",
          review_for_task_id: "bot-task:work-1",
          reviewed_prompt: "Add SQLite index to bot_tasks migration",
          prompt: "Review finished work you did not write.\n\nWhat was assigned:\nfallback",
          outcome_detail_json: JSON.stringify({
            outcome: "failed",
            summary: "Missing UNIQUE index on bot_tasks(bot_id, ordinal).",
            verification: null,
            remainingRisks: "Concurrent inserts could duplicate ordinals.",
          }),
        }),
        // 2. Verified task with non-trivial remainingRisks -> extracted as review risk note.
        makeRow({
          task_id: "bot-task:work-2",
          kind: "task",
          status: "done",
          outcome: "verified",
          prompt: "Refactor OAuth callback validation",
          outcome_detail_json: JSON.stringify({
            outcome: "verified",
            summary: "Updated OAuth callback handler.",
            verification: "Ran OAuth unit tests.",
            remainingRisks: "Windows redirect URI casing was not tested on live browser.",
          }),
        }),
        // 3. Verified task with trivial remainingRisks ("none") -> ignored.
        makeRow({
          task_id: "bot-task:work-3",
          kind: "task",
          status: "done",
          outcome: "verified",
          prompt: "Clean up helper formatting",
          outcome_detail_json: JSON.stringify({
            outcome: "verified",
            summary: "Formatted helper file.",
            verification: "vp fmt --check",
            remainingRisks: "none",
          }),
        }),
        // 4. Non-verified task receipt (completed_unverified) -> extracted.
        makeRow({
          task_id: "bot-task:work-4",
          kind: "task",
          status: "done",
          outcome: "completed_unverified",
          prompt: "Update Windows atomicWrite retry logic",
          outcome_detail_json: JSON.stringify({
            outcome: "completed_unverified",
            summary: "Could not verify Windows EBUSY rename contention locally.",
            verification: null,
            remainingRisks: null,
          }),
        }),
        // 5. Actionable validation failure -> extracted as failure.
        makeRow({
          task_id: "bot-task:fail-validation",
          kind: "task",
          status: "failed",
          outcome: "failed",
          prompt: "Plan migration script for bot_tasks",
          failure_detail: JSON.stringify({
            class: "validation_error",
            code: "bot_plan_missing",
            message: "The bot did not return a usable plan. No execution was started.",
            retryable: true,
          }),
        }),
        // 6. Rate-limit 429 failure -> filtered out as transient noise.
        makeRow({
          task_id: "bot-task:fail-429",
          kind: "task",
          status: "failed",
          outcome: "failed",
          prompt: "Add SQLite migration",
          failure_detail: JSON.stringify({
            class: "usage_limit",
            code: "rate_limit_exceeded",
            message: "HTTP 429 Too Many Requests from upstream provider.",
            retryable: true,
          }),
        }),
        // 7. Transport/network failure -> filtered out as transient noise.
        makeRow({
          task_id: "bot-task:fail-transport",
          kind: "task",
          status: "failed",
          outcome: "failed",
          prompt: "Add SQLite migration",
          failure_detail: JSON.stringify({
            class: "transport_error",
            code: "ETIMEDOUT",
            message: "Socket hang up while streaming response.",
            retryable: true,
          }),
        }),
        // 8. Provider error mentioning closed transport -> filtered out as transient noise.
        makeRow({
          task_id: "bot-task:fail-mcp-transport",
          kind: "task",
          status: "failed",
          outcome: "failed",
          prompt: "Check linear issues",
          failure_detail: JSON.stringify({
            class: "provider_error",
            code: null,
            message: "MCP server `linear` closed the transport.",
            retryable: null,
          }),
        }),
        // 9. Non-retryable actionable provider/build error -> extracted as failure.
        makeRow({
          task_id: "bot-task:fail-build",
          kind: "task",
          status: "failed",
          outcome: "failed",
          prompt: "Edit apps/server/src/bots/BotDispatcher.ts",
          failure_detail: JSON.stringify({
            class: "provider_error",
            code: "typecheck_failed",
            message: "TypeScript compile failed in BotDispatcher.ts: missing ProjectId import.",
            retryable: false,
          }),
        }),
      ];

      const lessons = extractGuardrailLessons(rows);
      assert.strictEqual(lessons.length, 5);
      assert.deepStrictEqual(
        lessons.map((lesson) => [lesson.taskId, lesson.source] as const),
        [
          ["bot-task:review-1", "review"],
          ["bot-task:work-2", "review"],
          ["bot-task:work-4", "review"],
          ["bot-task:fail-validation", "failure"],
          ["bot-task:fail-build", "failure"],
        ],
      );
      assert.include(
        lessons[0]?.summary ?? "",
        "Missing UNIQUE index on bot_tasks(bot_id, ordinal).",
      );
      assert.include(lessons[0]?.summary ?? "", "Concurrent inserts could duplicate ordinals.");
      assert.strictEqual(lessons[0]?.reviewForTaskId, "bot-task:work-1");
      assert.strictEqual(lessons[0]?.contextText, "Add SQLite index to bot_tasks migration");
      assert.include(lessons[1]?.summary ?? "", "Windows redirect URI casing");
      assert.include(lessons[4]?.summary ?? "", "typecheck_failed:");

      // No lesson either, but waiting does not sign the account in again.
      const signedOut = {
        class: "provider_error",
        code: "token_expired",
        message: "Sign in again to go on.",
        retryable: null,
      } as const;
      assert.isFalse(isPassingFailure(signedOut));
      assert.deepStrictEqual(
        extractGuardrailLessons([
          makeRow({ status: "failed", failure_detail: JSON.stringify(signedOut) }),
        ]),
        [],
      );
    }),
);

it.effect(
  "selectGuardrailNotes ranks by prompt/path relevance and recency, excludes active task and unrelated noise, deduplicates, and enforces char budget",
  () =>
    Effect.sync(() => {
      const lessons: ReadonlyArray<GuardrailLesson> = [
        // Duplicate of current task's own prior review -> must be excluded by excludeTaskId.
        {
          source: "review",
          summary: "Current task round 1 already told you to add migration index.",
          recordedAt: "2026-12-20T11:55:00.000Z",
          taskId: "bot-task:review-self",
          reviewForTaskId: "bot-task:current",
          contextText: "Add SQLite migration index",
        },
        // Exact self task -> excluded.
        {
          source: "failure",
          summary: "Current task direct failure on migration index.",
          recordedAt: "2026-12-20T11:50:00.000Z",
          taskId: "bot-task:current",
          reviewForTaskId: null,
          contextText: "Add SQLite migration index",
        },
        // Unrelated CSS task -> must never be selected.
        {
          source: "review",
          summary: "Button contrast in DarkModeHeader.tsx failed WCAG AA ratio.",
          recordedAt: "2026-12-20T11:59:00.000Z",
          taskId: "bot-task:css",
          reviewForTaskId: null,
          contextText: "Fix dark mode button styling",
        },
        // Older SQLite migration lesson.
        {
          source: "review",
          summary:
            "SQLite migration scripts must wrap schema changes with idempotent index checks.",
          recordedAt: "2026-11-01T00:00:00.000Z",
          taskId: "bot-task:old-mig",
          reviewForTaskId: null,
          contextText: "Update SQLite migration",
        },
        // Newer SQLite migration lesson (same topic, higher recency).
        {
          source: "review",
          summary:
            "Ensure bot_tasks migration preserves readOnly queries and adds composite index.",
          recordedAt: "2026-12-20T10:00:00.000Z",
          taskId: "bot-task:new-mig",
          reviewForTaskId: null,
          contextText: "Update bot_tasks SQLite migration",
          paths: ["apps/server/src/persistence/Migrations/148_BotReviewGate.ts"],
        },
        // Near-duplicate of new-mig -> must be deduplicated.
        {
          source: "review",
          summary:
            "Ensure bot_tasks migration preserves readOnly queries and adds composite index!",
          recordedAt: "2026-12-19T10:00:00.000Z",
          taskId: "bot-task:dup-mig",
          reviewForTaskId: null,
          contextText: "Update bot_tasks SQLite migration",
        },
        // Path-matched lesson whose summary does not repeat the file name.
        {
          source: "lesson",
          summary: "Keep original prompt verbatim instead of appending revision text into SQL.",
          recordedAt: "2026-12-20T09:00:00.000Z",
          taskId: "bot-task:path-match",
          reviewForTaskId: null,
          paths: ["apps/server/src/bots/BotDispatcher.ts"],
        },
      ];

      const selected = selectGuardrailNotes({
        prompt: "Update bot_tasks SQLite migration and review dispatch in BotDispatcher.ts",
        paths: ["apps/server/src/bots/BotDispatcher.ts"],
        lessons,
        excludeTaskId: "bot-task:current",
        nowMs: NOW_MS,
      });

      assert.strictEqual(selected.length, 3);
      // Path-matched and recent relevant notes appear; self-task, duplicate, and unrelated CSS are absent.
      const joined = selected.map((note) => note.summary).join("\n");
      assert.include(joined, "Keep original prompt verbatim");
      assert.include(joined, "composite index");
      assert.include(joined, "idempotent index checks");
      assert.notInclude(joined, "Current task");
      assert.notInclude(joined, "DarkModeHeader");

      // Recent migration lesson ranks ahead of older one when path match is absent.
      const migrationOnly = selectGuardrailNotes({
        prompt: "Write a new SQLite migration for bot_tasks",
        lessons: [
          {
            source: "review",
            summary: "SQLite migration missed composite index on bot_tasks.",
            recordedAt: "2026-10-01T00:00:00.000Z",
            taskId: "bot-task:older",
          },
          {
            source: "review",
            summary: "SQLite migration missed foreign key index on bot_tasks.",
            recordedAt: "2026-12-20T11:00:00.000Z",
            taskId: "bot-task:newer",
          },
        ],
        nowMs: NOW_MS,
      });
      assert.strictEqual(migrationOnly.length, 2);
      assert.include(migrationOnly[0]?.summary ?? "", "foreign key index");

      // Unrelated query gets zero notes.
      const unrelated = selectGuardrailNotes({
        prompt: "Translate Japanese marketing landing copy",
        lessons,
        nowMs: NOW_MS,
      });
      assert.strictEqual(unrelated.length, 0);

      // Budget caps both maxNotes (default 4) and maxTotalChars (default 1,000, custom 120).
      const longLessons: Array<GuardrailLesson> = Array.from({ length: 6 }, (_, index) => ({
        source: "review",
        summary: `Migration rule #${index + 1}: verify sqlite schema column_${index + 1} with ${"detail ".repeat(40)}`,
        recordedAt: `2026-12-20T0${index}:00:00.000Z`,
        taskId: `bot-task:long-${index}`,
      }));
      const defaultCapped = selectGuardrailNotes({
        prompt: "Verify sqlite migration schema",
        lessons: longLessons,
        nowMs: NOW_MS,
      });
      assert.isAtMost(defaultCapped.length, 4);
      const totalDefaultChars = defaultCapped.reduce((acc, note) => acc + note.summary.length, 0);
      assert.isAtMost(totalDefaultChars, 1_000);

      const tightCapped = selectGuardrailNotes({
        prompt: "Verify sqlite migration schema",
        lessons: longLessons,
        maxNotes: 4,
        maxTotalChars: 120,
        nowMs: NOW_MS,
      });
      assert.isAbove(tightCapped.length, 0);
      const totalTightChars = tightCapped.reduce((acc, note) => acc + note.summary.length, 0);
      assert.isAtMost(totalTightChars, 120);
    }),
);

it.effect("selectGuardrailNotes handles Korean prompts with particles", () =>
  Effect.sync(() => {
    const notes = selectGuardrailNotes({
      prompt: "로그인 페이지에서 OAuth 콜백 검증을 보완해줘",
      lessons: [
        {
          source: "review",
          summary: "로그인 페이지 OAuth 콜백 리다이렉트 호스트 화이트리스트 검증 누락.",
          recordedAt: NOW_ISO,
          taskId: "bot-task:kr-1",
        },
        {
          source: "review",
          summary: "차트 툴팁 색상이 다크 모드에서 흐리게 보임.",
          recordedAt: NOW_ISO,
          taskId: "bot-task:kr-2",
        },
      ],
      nowMs: NOW_MS,
    });
    assert.strictEqual(notes.length, 1);
    assert.include(notes[0]?.summary ?? "", "OAuth 콜백");
  }),
);

it.effect(
  "makeBotGuardrailService bounds LRU cache to 64 projects, respects TTL, invalidates immediately, and supports recordLesson",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      let currentNow = NOW_MS;
      const service = makeBotGuardrailService(sql, {
        maxCachedProjects: 64,
        cacheTtlMs: 60_000,
        now: () => currentNow,
      });

      const projectA = ProjectId.make("project:alpha");
      const botA = "bot:alpha";
      yield* sql`
      INSERT INTO bots ${sql.insert({
        bot_id: botA,
        name: "Alpha",
        purpose: "Database work",
        avatar_seed: "seed",
        avatar_hue: 10,
        project_id: projectA,
        model_selection_json: null,
        created_at: NOW_ISO,
        updated_at: NOW_ISO,
        archived_at: null,
      })}
    `;

      // Initial query caches empty DB lessons for projectA.
      const before = yield* service.selectForTask({
        projectId: projectA,
        prompt: "Add sqlite migration index",
      });
      assert.strictEqual(before.length, 0);

      // Insert a review rejection row directly into SQLite while cache is still fresh.
      yield* sql`
      INSERT INTO bot_tasks ${sql.insert({
        task_id: "bot-task:rev-1",
        bot_id: botA,
        ordinal: 1,
        prompt: "Review finished work",
        status: "done",
        thread_id: null,
        kind: "review",
        outcome: "failed",
        outcome_detail_json: JSON.stringify({
          outcome: "failed",
          summary: "SQLite migration missed unique index on bot_tasks.",
          verification: null,
          remainingRisks: null,
        }),
        created_at: NOW_ISO,
        completed_at: NOW_ISO,
      })}
    `;

      // Still cached within TTL -> old result returned without re-querying.
      const cached = yield* service.selectForTask({
        projectId: projectA,
        prompt: "Add sqlite migration index",
      });
      assert.strictEqual(cached.length, 0);

      // Explicit invalidation forces an immediate fresh SQLite read.
      yield* service.invalidateProject(projectA);
      const refreshed = yield* service.selectForTask({
        projectId: projectA,
        prompt: "Add sqlite migration index",
      });
      assert.strictEqual(refreshed.length, 1);
      assert.include(refreshed[0]?.summary ?? "", "unique index on bot_tasks");

      // Insert another lesson and advance clock past 60s TTL -> refreshes automatically.
      yield* sql`
      INSERT INTO bot_tasks ${sql.insert({
        task_id: "bot-task:rev-2",
        bot_id: botA,
        ordinal: 2,
        prompt: "Review finished work",
        status: "done",
        thread_id: null,
        kind: "review",
        outcome: "failed",
        outcome_detail_json: JSON.stringify({
          outcome: "failed",
          summary: "SQLite migration forgot WAL checkpoint safety test.",
          verification: null,
          remainingRisks: null,
        }),
        created_at: NOW_ISO,
        completed_at: NOW_ISO,
      })}
    `;
      currentNow += 61_000;
      const afterTtl = yield* service.selectForTask({
        projectId: projectA,
        prompt: "Add sqlite migration index",
      });
      assert.strictEqual(afterTtl.length, 2);

      // recordLesson adds an in-memory lesson preserved across DB cache invalidation.
      yield* service.recordLesson({
        projectId: projectA,
        lesson: {
          source: "lesson",
          summary: "Never drop columns in SQLite migrations without table rebuild.",
          recordedAt: NOW_ISO,
        },
      });
      yield* service.invalidateProject(projectA);
      const withManual = yield* service.selectForTask({
        projectId: projectA,
        prompt: "Alter SQLite migration column",
      });
      assert.isTrue(
        withManual.some((note) => note.summary.includes("Never drop columns in SQLite migrations")),
      );

      // Populate 80 distinct projects and assert LRU cache stays strictly bounded at 64.
      for (let index = 0; index < 80; index += 1) {
        yield* service.selectForTask({
          projectId: ProjectId.make(`project:lru-${index}`),
          prompt: "check lru eviction",
        });
      }
      assert.strictEqual(yield* service.cacheSize(), 64);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "BotGuardrailService.layer reads SQLite lessons and layerTest serves seeded in-memory lessons",
  () =>
    Effect.gen(function* () {
      const projectId = ProjectId.make("project:layer-check");

      // Verify live SQLite layer.
      const liveLayer = BotGuardrailServiceLayer.pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
      );
      const liveNotes = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const guardrails = yield* BotGuardrailService;
        yield* sql`
        INSERT INTO bots ${sql.insert({
          bot_id: "bot:live",
          name: "Live",
          purpose: "Test",
          avatar_seed: "seed",
          avatar_hue: 40,
          project_id: projectId,
          model_selection_json: null,
          created_at: NOW_ISO,
          updated_at: NOW_ISO,
          archived_at: null,
        })}
      `;
        yield* sql`
        INSERT INTO bot_tasks ${sql.insert({
          task_id: "bot-task:live-rev",
          bot_id: "bot:live",
          ordinal: 1,
          prompt: "Review finished work",
          status: "done",
          thread_id: null,
          kind: "review",
          outcome: "failed",
          outcome_detail_json: JSON.stringify({
            outcome: "failed",
            summary: "Webhook signature verification skipped HMAC timingSafeEqual.",
            verification: null,
            remainingRisks: null,
          }),
          created_at: NOW_ISO,
          completed_at: NOW_ISO,
        })}
      `;
        // Work that never started says nothing about the project.
        yield* sql`
        INSERT INTO bot_tasks ${sql.insert({
          task_id: "bot-task:never-started",
          bot_id: "bot:live",
          ordinal: 2,
          prompt: "Fix webhook signature verification",
          status: "failed",
          thread_id: null,
          outcome: "failed",
          failure_detail: JSON.stringify({
            class: "validation_error",
            code: "task_not_started",
            message: "No account for the webhook signature work is switched on.",
            retryable: false,
          }),
          created_at: NOW_ISO,
          completed_at: NOW_ISO,
        })}
      `;
        return yield* guardrails.selectForTask({
          projectId,
          prompt: "Fix webhook signature verification",
        });
      }).pipe(Effect.provide(liveLayer));
      assert.strictEqual(liveNotes.length, 1);
      assert.include(liveNotes[0]?.summary ?? "", "timingSafeEqual");

      // Verify layerTest without SQLite.
      const testLayer = BotGuardrailServiceLayerTest(
        {
          [projectId]: [
            {
              source: "lesson",
              summary: "Always validate webhook signature before JSON parsing.",
              recordedAt: NOW_ISO,
            },
          ],
        },
        { now: () => NOW_MS },
      );
      const testNotes = yield* Effect.gen(function* () {
        const guardrails = yield* BotGuardrailService;
        return yield* guardrails.selectForTask({
          projectId,
          prompt: "Update webhook signature handler",
        });
      }).pipe(Effect.provide(testLayer));
      assert.strictEqual(testNotes.length, 1);
      assert.include(testNotes[0]?.summary ?? "", "validate webhook signature");
    }),
);
