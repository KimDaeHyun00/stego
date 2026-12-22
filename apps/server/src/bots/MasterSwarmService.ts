import {
  type Bot,
  type ModelSelection,
  WorkflowRequestError,
  type WorkflowStartMasterSwarmInput,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";

import * as BotService from "./BotService.ts";
import { MASTER_SWARM_VERSION, MASTER_SWARM_WORKFLOW } from "../workflows/masterSwarm.ts";
import * as Workflows from "../workflows/Workflows.ts";

const requestError = (message: string) => new WorkflowRequestError({ message });

const scopedIdempotencyKey = (botId: string, idempotencyKey: string) =>
  `master-bot:${encodeURIComponent(botId)}:${encodeURIComponent(idempotencyKey)}`;

const toWorkflowModel = (selection: ModelSelection) => ({
  instanceId: selection.instanceId,
  model: selection.model,
  ...(selection.options === undefined ? {} : { options: selection.options }),
  ...(selection.poolId === undefined ? {} : { poolId: selection.poolId }),
  ...(selection.chainId === undefined ? {} : { chainId: selection.chainId }),
  ...(selection.chainHopIndex === undefined ? {} : { chainHopIndex: selection.chainHopIndex }),
});

const buildWorkerRoutes = (bot: Bot, roster: ReadonlyArray<Bot>) => {
  const routes: Array<{
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    readonly model: ReturnType<typeof toWorkflowModel>;
  }> = [];
  const seen = new Set<string>();

  for (const route of bot.swarmRoutes ?? []) {
    if (seen.has(route.id)) continue;
    seen.add(route.id);
    routes.push({
      id: route.id,
      label: route.label,
      ...(route.description === undefined ? {} : { description: route.description }),
      model: toWorkflowModel(route.modelSelection),
    });
  }

  for (const candidate of roster) {
    if (
      candidate.id === bot.id ||
      candidate.projectId !== bot.projectId ||
      candidate.archivedAt !== null ||
      candidate.role !== "teammate" ||
      candidate.modelSelection === null
    ) {
      continue;
    }
    const id = `teammate:${candidate.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const description = candidate.purpose.trim();
    routes.push({
      id,
      label: candidate.name,
      ...(description.length > 0 ? { description } : {}),
      model: toWorkflowModel(candidate.modelSelection),
    });
  }

  return routes;
};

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
  if (selection === null) {
    return yield* requestError("The master bot needs a model selection.");
  }
  const reviewer = bot.reviewGate ? (bot.reviewModelSelection ?? selection) : undefined;
  const workerRoutes = buildWorkerRoutes(bot, roster.bots);
  return yield* workflows
    .start(
      MASTER_SWARM_WORKFLOW,
      {
        botId: bot.id,
        botName: bot.name,
        ...(bot.runtimeMode === "full-access" ? {} : { workerMode: bot.runtimeMode }),
        ...(reviewer === undefined ? {} : { reviewModel: toWorkflowModel(reviewer) }),
        ...(workerRoutes.length === 0 ? {} : { workerRoutes }),
        request: input.request,
        project: bot.projectId,
        baseRef: input.baseRef,
        model: toWorkflowModel(selection),
      },
      {
        version: MASTER_SWARM_VERSION,
        idempotencyKey: scopedIdempotencyKey(bot.id, input.idempotencyKey),
      },
    )
    .pipe(Effect.mapError((error) => requestError(error.message)));
});
