import { BOT_PLAN_MAX_LENGTH } from "@stego-dev/contracts";
import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

export type PlanArtifactExtraction =
  | { readonly type: "plan"; readonly plan: string }
  | { readonly type: "missing" }
  | { readonly type: "malformed"; readonly reason: string };

export class PlanArtifacts extends Context.Service<
  PlanArtifacts,
  {
    /** Extracts the bounded markdown plan artifact from a completed planning turn. */
    readonly extract: (text: string) => PlanArtifactExtraction;
  }
>()("stego/harness/PlanArtifacts") {}

function extractPlanArtifact(text: string): PlanArtifactExtraction {
  const plan = text.trim();
  if (plan.length === 0) return { type: "missing" };
  if (plan.length > BOT_PLAN_MAX_LENGTH) {
    return { type: "malformed", reason: "the plan is too large" };
  }
  return { type: "plan", plan };
}

export const layer = Layer.succeed(PlanArtifacts, {
  extract: extractPlanArtifact,
});
