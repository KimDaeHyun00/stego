import {
  LIVE_SWARM_EVERYONE,
  LIVE_SWARM_LEAD,
  LIVE_SWARM_OWNER,
  type LiveSwarmError,
  LiveSwarmId,
  type LiveSwarmPost,
  type LiveSwarmTask,
  OrchestratorMcpFailure,
  type OrchestratorMcpTarget,
} from "@stego-dev/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { excerpt, isLive, resolveRecipients } from "../../../swarm/liveSwarm.logic.ts";
import * as LiveSwarmService from "../../../swarm/LiveSwarmService.ts";
import * as LiveSwarmStore from "../../../swarm/LiveSwarmStore.ts";
import type { SwarmState } from "../../../swarm/LiveSwarmStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { SwarmToolkit } from "./tools.ts";

const NEWEST_POSTS = 15;
const POST_EXCERPT_LENGTH = 600;
/** Some engines cut a tool's answer near 10 KB. */
const ANSWER_LENGTH = 7_500;
const LAST_WORDS_LENGTH = 200;

const refuse = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const refused = (error: LiveSwarmError) => refuse(error.message);

/** Who is calling: a member of a swarm, or the master in its own chat, where it speaks for the owner. */
const callerSeat = Effect.fn("SwarmToolkit.callerSeat")(function* (wanted?: string) {
  const { thread } = yield* McpInvocationContext.McpInvocationContext;
  if (thread?.swarm !== undefined) return thread.swarm;
  const store = yield* LiveSwarmStore.LiveSwarmStore;
  const own = (yield* store.list.pipe(Effect.mapError(refused))).filter(
    (swarm) => swarm.botId === thread?.botId,
  );
  const swarm =
    wanted === undefined
      ? (own.find((candidate) => !LiveSwarmStore.isFinished(candidate)) ?? own[0])
      : own.find((candidate) => candidate.id === wanted);
  if (swarm === undefined)
    return yield* refuse(
      wanted === undefined
        ? "You have no swarm yet. Start one with swarm_start."
        : `You have no swarm ${wanted}. Yours are: ${own.map((candidate) => candidate.id).join(", ") || "none"}.`,
    );
  return { swarmId: swarm.id, handle: LIVE_SWARM_OWNER };
});

const leadSeat = Effect.gen(function* () {
  const { thread } = yield* McpInvocationContext.McpInvocationContext;
  if (thread?.swarm?.handle !== LIVE_SWARM_LEAD)
    return yield* refuse("Only the swarm's lead can do this. Write to it with swarm_post.");
  return thread.swarm.swarmId;
});

/** The model a call names for a member, or undefined when it names none. */
const namedModel = Effect.fn("SwarmToolkit.namedModel")(function* (
  swarmId: LiveSwarmId,
  named: {
    readonly target?: OrchestratorMcpTarget | undefined;
    readonly model?: string | undefined;
  },
) {
  const { model, target } = named;
  if (target !== undefined) {
    if (model !== undefined) return yield* refuse("Name `target` or `model`, not both.");
    const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
    const caller = yield* McpInvocationContext.McpInvocationContext;
    return yield* orchestrator.resolveModelTarget(caller, target);
  }
  if (model === undefined) return undefined;
  const swarms = yield* LiveSwarmService.LiveSwarmService;
  return yield* swarms.modelFor(swarmId, model).pipe(Effect.mapError(refused));
});

const taskLine = (state: SwarmState, task: LiveSwarmTask) => ({
  id: task.id,
  title: task.title,
  state: task.state,
  ...(task.groupId === null ? {} : { group: state.groups.get(task.groupId)?.name ?? task.groupId }),
  ...(task.owner === null ? {} : { owner: task.owner }),
  ...(task.waitingOn.length === 0 ? {} : { waitingOn: task.waitingOn }),
  ...(task.note === null ? {} : { note: task.note }),
});

const newestFirst = (posts: ReadonlyArray<LiveSwarmPost>) => posts.toReversed();

export const layer = McpToolAccess.toLayer(SwarmToolkit, {
  swarm_start: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { botRole, thread } = yield* McpInvocationContext.McpInvocationContext;
      const store = yield* LiveSwarmStore.LiveSwarmStore;
      const swarms = yield* LiveSwarmService.LiveSwarmService;
      const random = yield* SecureRandom.SecureRandom;
      if (thread?.botId === undefined || thread.swarm !== undefined)
        return yield* refuse("Only a bot can start a swarm, from its own conversation.");
      if (botRole !== undefined && botRole !== "master")
        return yield* refuse("Only a project's captain can lead a swarm.");
      const running = (yield* store.list.pipe(Effect.mapError(refused))).find(
        (swarm) => swarm.botId === thread.botId && isLive(swarm) && swarm.goal === input.goal,
      );
      const swarm =
        running ??
        (yield* swarms
          .start({
            botId: thread.botId,
            goal: input.goal,
            clientRequestId: `mcp:${yield* random.uuidV4().pipe(Effect.orDie)}`,
            ...(input.approvePlan === undefined ? {} : { approvePlan: input.approvePlan }),
            ...(input.atOnce === undefined ? {} : { maxWorking: input.atOnce }),
            byBot: true,
          })
          .pipe(Effect.mapError(refused)));
      return {
        swarm: swarm.id,
        status: swarm.status,
        next: "Tell the owner it has started and that they can watch it on the swarm page. Then end your turn.",
      };
    }),
  ),
  swarm_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const swarms = yield* LiveSwarmService.LiveSwarmService;
      const random = yield* SecureRandom.SecureRandom;
      const { handle, swarmId } = yield* callerSeat(input.swarm);
      const post = yield* swarms
        .post({
          swarmId,
          from: handle,
          to: input.to,
          body: input.body,
          kind: input.kind,
          taskId: input.task,
          key: yield* random.uuidV4().pipe(Effect.orDie),
        })
        .pipe(Effect.mapError(refused));
      return { post: post.seq, to: post.to };
    }),
  ),
  swarm_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const store = yield* LiveSwarmStore.LiveSwarmStore;
      const { swarmId } = yield* callerSeat(input.swarm);
      const state = yield* store.get(swarmId).pipe(Effect.mapError(refused));
      const wanted = input.posts === undefined ? undefined : new Set(input.posts);
      const name = input.with?.replace(/^@/u, "").toLowerCase();
      const text = input.search?.toLowerCase();
      const found = newestFirst(state.posts).filter(
        (post) =>
          (wanted === undefined || wanted.has(post.seq)) &&
          (input.before === undefined || post.seq < input.before) &&
          (name === undefined ||
            post.from?.toLowerCase() === name ||
            post.to.some((reader) => reader.toLowerCase() === name)) &&
          (text === undefined || post.body.toLowerCase().includes(text)),
      );
      let room = ANSWER_LENGTH;
      const shown = [];
      for (const post of found) {
        const body =
          wanted === undefined && post.body.length > POST_EXCERPT_LENGTH
            ? `${post.body.slice(0, POST_EXCERPT_LENGTH).trimEnd()}…`
            : post.body;
        // One post always fits; the rest only as long as there is room for them.
        if (
          shown.length > 0 &&
          (body.length > room || (wanted === undefined && shown.length === NEWEST_POSTS))
        )
          break;
        room -= body.length + 120;
        shown.push({
          post: post.seq,
          from: post.from ?? "stego",
          to: post.to,
          kind: post.kind,
          at: post.createdAt,
          ...(post.taskId === null ? {} : { task: post.taskId }),
          body,
          ...(body === post.body ? {} : { cut: true }),
        });
      }
      return { posts: shown.toReversed(), older: shown.length < found.length };
    }),
  ),
  swarm_status: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const store = yield* LiveSwarmStore.LiveSwarmStore;
      const { swarmId } = yield* callerSeat(input.swarm);
      const state = yield* store.get(swarmId).pipe(Effect.mapError(refused));
      const { swarm } = state;
      return {
        swarm: swarm.id,
        title: swarm.title,
        status: swarm.status,
        ...(swarm.summary === null ? {} : { summary: swarm.summary }),
        ...(swarm.report === null ? {} : { report: excerpt(swarm.report, ANSWER_LENGTH / 3) }),
        ...(swarm.question === null ? {} : { openQuestion: swarm.question.seq }),
        tasks: [...state.tasks.values()].map((task) => taskLine(state, task)),
        members: [...state.members.values()]
          .filter((member) => member.state !== "retired" || LiveSwarmStore.isFinished(swarm))
          .map((member) => ({
            name: member.handle,
            role: excerpt(member.role, LAST_WORDS_LENGTH),
            model: member.modelSelection.model,
            state: member.state,
            ...(member.paths.length === 0 ? {} : { owns: member.paths }),
            ...(member.activity === null ? {} : { doing: member.activity }),
            ...(member.failure === null
              ? {}
              : { failure: excerpt(member.failure, LAST_WORDS_LENGTH) }),
            ...(member.lastWords === null
              ? {}
              : { lastWords: excerpt(member.lastWords, LAST_WORDS_LENGTH) }),
          })),
        posts: state.posts.length,
      };
    }),
  ),
  swarm_task: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const store = yield* LiveSwarmStore.LiveSwarmStore;
      const swarms = yield* LiveSwarmService.LiveSwarmService;
      const { handle, swarmId } = yield* callerSeat();
      const task = yield* swarms
        .setTask(swarmId, handle, { ...input, owner: input.owner === "" ? null : input.owner })
        .pipe(Effect.mapError(refused));
      return taskLine(yield* store.get(swarmId).pipe(Effect.mapError(refused)), task);
    }),
  ),
  swarm_plan: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const store = yield* LiveSwarmStore.LiveSwarmStore;
      const swarms = yield* LiveSwarmService.LiveSwarmService;
      const swarmId = yield* leadSeat;
      const tasks = yield* swarms
        .plan(swarmId, {
          ...input,
          tasks: input.tasks?.map((task) => ({
            ...task,
            owner: task.owner === "" ? null : task.owner,
          })),
        })
        .pipe(Effect.mapError(refused));
      const state = yield* store.get(swarmId).pipe(Effect.mapError(refused));
      return { tasks: tasks.map((task) => taskLine(state, task)) };
    }),
  ),
  swarm_add: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const store = yield* LiveSwarmStore.LiveSwarmStore;
      const swarms = yield* LiveSwarmService.LiveSwarmService;
      const swarmId = yield* leadSeat;
      // Every model is checked first, so one that is refused adds nobody.
      const members = yield* Effect.forEach(input.members, ({ model, target, ...member }) =>
        Effect.map(namedModel(swarmId, { model, target }), (modelSelection) => ({
          ...member,
          modelSelection,
        })),
      );
      const { added, warnings } = yield* swarms
        .addMembers(swarmId, members)
        .pipe(Effect.mapError(refused));
      const { swarm } = yield* store.get(swarmId).pipe(Effect.mapError(refused));
      return {
        added,
        ...(warnings.length === 0 ? {} : { warnings }),
        next: swarm.approvePlan
          ? "They start once the owner approved the plan. End your turn."
          : "They start now and report to you by themselves. End your turn.",
      };
    }),
  ),
  swarm_member: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const store = yield* LiveSwarmStore.LiveSwarmStore;
      const swarms = yield* LiveSwarmService.LiveSwarmService;
      const swarmId = yield* leadSeat;
      const state = yield* store.get(swarmId).pipe(Effect.mapError(refused));
      const members = [...state.members.values()];
      const { to, unknown } = resolveRecipients(
        { members, groups: [...state.groups.values()] },
        input.names,
        LIVE_SWARM_LEAD,
      );
      if (unknown.length > 0) return yield* refuse(`Nobody here is called ${unknown.join(", ")}.`);
      const handles = to.includes(LIVE_SWARM_EVERYONE)
        ? members
            .filter((member) => member.state !== "retired" && member.handle !== LIVE_SWARM_LEAD)
            .map((member) => member.handle)
        : to.filter((name) => name !== LIVE_SWARM_OWNER);
      const modelSelection =
        input.action === "model" ? yield* namedModel(swarmId, input) : undefined;
      if (input.action === "model" && modelSelection === undefined)
        return yield* refuse("Name the model.");
      for (const handle of handles) {
        yield* swarms
          .controlMember(
            {
              swarmId,
              handle,
              action: input.action === "stop" ? "retire" : input.action,
              ...(modelSelection === undefined ? {} : { modelSelection }),
            },
            "lead",
          )
          .pipe(Effect.mapError(refused));
      }
      return { done: handles };
    }),
  ),
  swarm_finish: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const swarms = yield* LiveSwarmService.LiveSwarmService;
      const swarmId = yield* leadSeat;
      yield* swarms.finish(LiveSwarmId.make(swarmId), input).pipe(Effect.mapError(refused));
      return { next: "The owner has your report. End your turn without repeating it." };
    }),
  ),
});
