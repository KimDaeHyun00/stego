// Where the user's rules take effect: the model new work starts on, and what a turn is told.
import {
  WorkRulesError,
  type IntentCheck,
  type ModelSelection,
  type ProjectId,
  type ProviderInstanceId,
  type WorkSurface,
} from "@stego-dev/contracts";
import { workPreferenceCatalog } from "@stego-dev/shared/workPreferences";
import {
  activeWorkRules,
  resolveWorkRuleModel,
  rulesForRequest,
  rulesToTell,
} from "@stego-dev/shared/workRules";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { intentCheckNote, workRulesNote } from "./workRuleNotes.ts";
import * as WorkRules from "./WorkRules.ts";

export class AppliedWorkRules extends Context.Service<
  AppliedWorkRules,
  {
    /**
     * What new work starts on: the model the rules name, or else `base`. A named model that is
     * missing fails, because swapping in another is the user's decision.
     */
    readonly modelFor: (work: {
      readonly surface: WorkSurface;
      readonly projectId: ProjectId;
      /** What is asked for, which decides whether a rule about design holds. */
      readonly prompt: string;
      readonly base: ModelSelection | null;
    }) => Effect.Effect<ModelSelection | null, WorkRulesError>;
    /** The lines a turn carries after the user's words, or undefined when there are none. */
    readonly noteFor: (turn: {
      readonly surface: WorkSurface;
      readonly projectId: ProjectId;
      readonly instanceId: ProviderInstanceId;
      readonly cwd: string | null;
      readonly leadsSwarms: boolean;
      readonly prompt: string;
      /** What the user wrote, where they are there to answer a question about it. */
      readonly request?: { readonly text: string; readonly check: IntentCheck | undefined };
    }) => Effect.Effect<string | undefined>;
  }
>()("stego/workRules/AppliedWorkRules") {}

const make = Effect.gen(function* () {
  const rules = yield* WorkRules.WorkRules;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  const modelFor: AppliedWorkRules["Service"]["modelFor"] = Effect.fn("AppliedWorkRules.modelFor")(
    function* (work) {
      const model = resolveWorkRuleModel({
        ...work,
        rules: rulesForRequest(yield* rules.list, work.prompt),
        providers: yield* providerRegistry.getProviders,
      });
      if (model.type === "none") return work.base;
      if (model.type === "ready") return model.selection;
      return yield* new WorkRulesError({
        message: `Your work rule "${model.rule.text}" asks for ${model.wanted}, which is not available here. Change the rule in Settings, or choose a model for this work yourself.`,
      });
    },
  );

  const noteFor: AppliedWorkRules["Service"]["noteFor"] = Effect.fn("AppliedWorkRules.noteFor")(
    function* ({ request, ...turn }) {
      const active = activeWorkRules(rulesToTell(yield* rules.list, turn.prompt), turn);
      const providers = active.length === 0 ? [] : yield* providerRegistry.getProviders;
      const check =
        request === undefined
          ? undefined
          : (request.check ?? { mode: (yield* serverSettings.getSettings).intentCheckMode });
      const notes = [
        workRulesNote(active, workPreferenceCatalog(providers), {
          ...turn,
          provider: providers.find((provider) => provider.instanceId === turn.instanceId),
        }),
        request === undefined || check === undefined
          ? undefined
          : intentCheckNote(request.text, check),
      ].filter((note) => note !== undefined);
      return notes.length === 0 ? undefined : notes.join("\n\n");
    },
    // The work itself does not depend on the rules, so a failed read must not stop it.
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not read the work rules for a turn", { cause }).pipe(
        Effect.as(undefined),
      ),
    ),
  );

  return AppliedWorkRules.of({ modelFor, noteFor });
});

export const layer = Layer.effect(AppliedWorkRules, make);
