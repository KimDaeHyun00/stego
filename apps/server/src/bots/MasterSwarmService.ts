import { WorkflowRequestError, type WorkflowStartMasterSwarmInput } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";

import * as BotService from "./BotService.ts";
import { MASTER_SWARM_VERSION, MASTER_SWARM_WORKFLOW } from "../workflows/masterSwarm.ts";
import * as Workflows from "../workflows/Workflows.ts";

const requestError = (message: string) => new WorkflowRequestError({ message });

const scopedIdempotencyKey = (botId: string, idempotencyKey: string) =>
  `master-bot:${encodeURIComponent(botId)}:${encodeURIComponent(idempotencyKey)}`;

export const startMasterSwarm = Effect.fn("MasterSwarmService.startMasterSwarm")(function* (
  input: WorkflowStartMasterSwarmInput,
) {
  const bots = yield* BotService.BotService;
  const workflows = yield* Workflows.Workflows;
  const roster = yield* bots
    .list()
    .pipe(Effect.mapError(() => requestError("Could not load the bot roster.")));
  const bot = roster.bots.find((candidate) => candidate.id === input.botId);
  if (bot === undefined || bot.archivedAt !== null || bot.role !== "master") {
    return yield* requestError("Only an active master bot can start a master swarm.");
  }
  const selection = bot.modelSelection;
  if (
    selection === null ||
    selection.poolId !== undefined ||
    selection.chainId !== undefined ||
    selection.chainHopIndex !== undefined
  ) {
    return yield* requestError("The master bot needs a concrete model selection.");
  }
  const reviewer = bot.reviewGate ? (bot.reviewModelSelection ?? selection) : undefined;
  if (
    reviewer &&
    (reviewer.poolId !== undefined ||
      reviewer.chainId !== undefined ||
      reviewer.chainHopIndex !== undefined)
  ) {
    return yield* requestError("The swarm reviewer needs a concrete model selection.");
  }
  return yield* workflows
    .start(
      MASTER_SWARM_WORKFLOW,
      {
        botId: bot.id,
        botName: bot.name,
        ...(bot.runtimeMode === "full-access" ? {} : { workerMode: bot.runtimeMode }),
        ...(reviewer === undefined
          ? {}
          : {
              reviewModel: {
                instanceId: reviewer.instanceId,
                model: reviewer.model,
                ...(reviewer.options === undefined ? {} : { options: reviewer.options }),
              },
            }),
        request: input.request,
        project: bot.projectId,
        baseRef: input.baseRef,
        model: {
          instanceId: selection.instanceId,
          model: selection.model,
          ...(selection.options === undefined ? {} : { options: selection.options }),
        },
      },
      {
        version: MASTER_SWARM_VERSION,
        idempotencyKey: scopedIdempotencyKey(bot.id, input.idempotencyKey),
      },
    )
    .pipe(Effect.mapError((error) => requestError(error.message)));
});
