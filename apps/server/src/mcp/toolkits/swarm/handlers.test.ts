import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  BotId,
  EnvironmentId,
  LiveSwarmId,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  ThreadId,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as LiveSwarmService from "../../../swarm/LiveSwarmService.ts";
import * as LiveSwarmStore from "../../../swarm/LiveSwarmStore.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import * as SwarmHandlers from "./handlers.ts";
import { SwarmToolkit } from "./tools.ts";

it.effect("members take any provider by target, and one that is refused adds nobody", () =>
  Effect.gen(function* () {
    const opus = { instanceId: ProviderInstanceId.make("claude-work"), model: "opus" };
    const added: Array<LiveSwarmService.SwarmMemberRequest> = [];
    const layer = McpToolAccess.HandlersLayer.layer(SwarmHandlers.layer).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          NodeCrypto.layer,
          McpToolAccessTestkit.liveThreadsLayer,
          Layer.succeed(McpInvocationContext.McpInvocationContext, {
            environmentId: EnvironmentId.make("environment:swarm"),
            requestNamespace: "provider-session:swarm",
            thread: {
              threadId: ThreadId.make("thread:lead"),
              providerSessionId: "provider-session:swarm",
              providerInstanceId: ProviderInstanceId.make("codex"),
              botId: BotId.make("bot:captain"),
              swarm: { swarmId: LiveSwarmId.make("swarm-1"), handle: "lead" },
            },
            client: undefined,
            capabilities: new Set(["orchestration" as const]),
            issuedAt: 0,
          }),
          Layer.mock(LiveSwarmStore.LiveSwarmStore)({
            get: () => Effect.succeed({ swarm: { approvePlan: false } } as never),
          }),
          Layer.mock(LiveSwarmService.LiveSwarmService)({
            addMembers: (_swarmId, requests) =>
              Effect.sync(() => {
                added.push(...requests);
                return { added: requests.map(({ name }) => name), warnings: [] };
              }),
          }),
          Layer.mock(OrchestratorMcpService.OrchestratorMcpService)({
            resolveModelTarget: (_scope, target) =>
              target.providerInstanceId === opus.instanceId
                ? Effect.succeed(opus)
                : Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "provider_unavailable",
                      message: "Provider is not authenticated.",
                    }),
                  ),
          }),
        ),
      ),
    );
    const add = (...models: ReadonlyArray<Record<string, unknown>>) =>
      Effect.gen(function* () {
        const toolkit = yield* SwarmToolkit;
        const members = models.map((model, index) => ({
          name: `m${index}`,
          role: "Helps",
          brief: "Do it",
          ...model,
        }));
        return yield* toolkit.handle("swarm_add", { members } as never).pipe(
          Stream.unwrap,
          Stream.runCollect,
          Effect.map((parts) => parts.at(-1)?.result),
        );
      }).pipe(Effect.provide(layer));

    const target = { providerInstanceId: "claude-work" };
    const signedOut = { providerInstanceId: "antigravity" };
    assert.deepInclude(yield* add({ target }, { target: signedOut }), {
      code: "provider_unavailable",
    });
    assert.deepInclude(yield* add({ target, model: "fast" }), { code: "invalid_request" });
    assert.deepEqual(added, []);

    yield* add({ target }, { target: JSON.stringify(target) }, {});
    assert.deepEqual(
      added.map(({ modelSelection }) => modelSelection),
      [opus, opus, undefined],
    );
  }),
);
