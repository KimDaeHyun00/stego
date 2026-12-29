// Model-facing text: what a turn is told about the user's standing rules, and about how far to
// check what they mean. It rides on every message it holds for, so it says no more than it must.
import type { IntentCheck, ServerProvider, WorkRule, WorkRuleAsks } from "@stego-dev/contracts";
import { findIntentGap, type IntentGap } from "@stego-dev/shared/intentCheck";
import { readWorkRuleAsks, type WorkPreferenceCatalog } from "@stego-dev/shared/workPreferences";
import { isSkillOffered } from "@stego-dev/shared/workRules";

export interface WorkRuleTurn {
  /** The agent's own provider entry, for the skills it can use in `cwd`. */
  readonly provider: ServerProvider | undefined;
  readonly cwd: string | null;
  /** Whether the agent leads swarms; only a project's captain bot does. */
  readonly leadsSwarms: boolean;
}

/** What Stego knows about a rule that its words do not say: what was agreed to, and what is there. */
function remarksOn(rule: WorkRule, asks: WorkRuleAsks, turn: WorkRuleTurn): ReadonlyArray<string> {
  const { grants } = rule;
  const words = rule.text.toLowerCase();
  const remarks: Array<string> = [];
  if (asks.model !== null || asks.unknownModel !== null || asks.effort !== null) {
    remarks.push("Stego sets the model.");
  }
  for (const skill of grants.skills) {
    if (!isSkillOffered(turn.provider, skill, turn.cwd)) {
      remarks.push(
        `Stego finds no skill "${skill}" here. If you have none by that name either, say so and use no other in its place.`,
      );
    } else if (!words.includes(skill.toLowerCase())) {
      remarks.push(`Use the skill "${skill}".`);
    }
  }
  const refused = asks.skills.filter((skill) => !grants.skills.includes(skill));
  if (refused.length > 0) {
    remarks.push(
      `They did not agree to ${refused.map((skill) => `"${skill}"`).join(", ")}: leave it out unless this message asks for it.`,
    );
  }
  if (grants.delegation) {
    remarks.push("They agreed to helpers here, which use more of their plan.");
  } else if (asks.delegation) {
    remarks.push("They did not agree to helpers: start none unless this message asks for them.");
  }
  if (grants.swarm || asks.swarm) {
    remarks.push(
      !turn.leadsSwarms
        ? "Only a captain bot can start a swarm. If this message calls for one, say so and start nothing in its place."
        : grants.swarm
          ? "They agreed to a swarm here, which uses more of their plan."
          : "They did not agree to a swarm: start none unless this message asks for one.",
    );
  }
  return remarks;
}

/** The rules that hold for a turn, or undefined when none does. `rules` are the active ones. */
export function workRulesNote(
  rules: ReadonlyArray<WorkRule>,
  catalog: WorkPreferenceCatalog,
  turn: WorkRuleTurn,
): string | undefined {
  if (rules.length === 0) return undefined;
  const lines = rules.map((rule) => {
    const remarks = remarksOn(rule, readWorkRuleAsks(rule.text, catalog), turn);
    const text = rule.text.replace(/\s+/g, " ");
    return `- ${text}${remarks.length === 0 ? "" : ` (${remarks.join(" ")})`}`;
  });
  return `[Stego: standing rules from the person you work for. What they ask for in this message comes first, also where it says otherwise.
${lines.join("\n")}]`;
}

const OPEN_QUESTION: Record<IntentGap, string> = {
  deletion: "what exactly goes away",
  release: "where the release goes",
  database: "which database this touches",
  rewrite: "how much of the code changes",
  direction: "what should get better",
};

/** How to deal with what the message leaves open, or undefined when nothing needs saying. */
export function intentCheckNote(request: string, check: IntentCheck): string | undefined {
  if (check.settled === true) return undefined;
  switch (check.mode) {
    case "fast":
      return "[Stego: they chose Fast. Do not stop to ask what they mean: take the likeliest reading, name it in one line, and start. What needs their permission still needs it.]";
    case "smart": {
      const gap = findIntentGap(request);
      return gap === null
        ? undefined
        : `[Stego: this message leaves open ${OPEN_QUESTION[gap]}. If the conversation does not settle it, ask that one question before you change anything: two or three choices, the one you recommend first, and room for an answer of their own.]`;
    }
    case "grill":
      return "[Stego: they chose Grill Me. Look in the workspace first, so that you ask only what it cannot tell you. Then ask one question at a time, each with two or three choices and the one you recommend first, until goal, limits and finish line are clear. Change nothing before you have summed that up and they say go. After a go, do that work without asking again.]";
  }
}
