import {
  BotId,
  BotTaskId,
  type MessageId,
  type OrchestrationV2DomainEvent,
} from "@stego-dev/contracts";
import * as NodeSqliteClient from "@stego-dev/shared/nodeSqliteClient";
import {
  findStandingInstructions,
  readWorkRuleAsks,
  workPreferenceCatalog,
} from "@stego-dev/shared/workPreferences";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { OWNER_TASK_CONDITION } from "../bots/ownerTask.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkRules from "./WorkRules.ts";

/** Finds standing instructions in what the user writes, and keeps them for their decision. */
export class WorkRuleReactor extends Context.Service<
  WorkRuleReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("stego/workRules/WorkRuleReactor") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventSink = yield* EventSink.EventSinkV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const rules = yield* WorkRules.WorkRules;

  /** The task whose words a bot's message carries, when the owner wrote them. */
  const ownerTask = (messageId: MessageId) =>
    sql<{ readonly task_id: string; readonly bot_id: string }>`
      SELECT task.task_id, task.bot_id
      FROM bot_task_inputs AS input
      JOIN bot_tasks AS task ON task.task_id = input.task_id
      WHERE input.message_id = ${messageId} AND ${sql.literal(OWNER_TASK_CONDITION)}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.map((rows) => rows[0]),
    );

  const handle: WorkRuleReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type !== "message.updated") return;
      const message = event.payload;
      if (
        message.role !== "user" ||
        message.createdBy !== "user" ||
        message.scheduledTaskId !== undefined ||
        message.context?.guest !== undefined
      ) {
        return;
      }
      const instructions = findStandingInstructions(message.text);
      if (instructions.length === 0) return;
      const { workRuleSuggestionsEnabled } = yield* serverSettings.getSettings;
      if (!workRuleSuggestionsEnabled) return;
      const thread = yield* projections.getThread(event.threadId);
      const task = thread.botId === undefined ? undefined : yield* ownerTask(message.id);
      // The same bot thread also carries what other bots and routines ask for.
      if (thread.botId !== undefined && task === undefined) return;
      const catalog = workPreferenceCatalog(yield* providerRegistry.getProviders);
      for (const text of instructions) {
        yield* rules.suggest({
          text,
          asks: readWorkRuleAsks(text, catalog),
          surface: task === undefined ? "code" : "bot",
          projectId: thread.projectId,
          threadId: thread.id,
          messageId: message.id,
          ...(task === undefined
            ? {}
            : { botId: BotId.make(task.bot_id), botTaskId: BotTaskId.make(task.task_id) }),
        });
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("looking for a standing instruction failed", {
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const start: WorkRuleReactor["Service"]["start"] = Effect.fn("WorkRuleReactor.start")(
    function* () {
      yield* forkParked(
        eventSink.latestSequence().pipe(
          Effect.flatMap((afterSequence) =>
            Stream.runForEach(
              eventSink.stream({ afterSequence, eventType: "message.updated" }),
              ({ event }) => handle(event),
            ),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("standing instruction event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return WorkRuleReactor.of({ start, handle });
});

export const layer = Layer.effect(WorkRuleReactor, make);
