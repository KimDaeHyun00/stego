import { describe, expect, it } from "vite-plus/test";

import { changedLines, splitSkill } from "./botKnowledge.logic";

// The owner approves what these return, so nothing may be missing from it.
describe("what an owner reads before a bot may keep it", () => {
  it("splits a new skill into what it is for and its steps", () => {
    expect(
      splitSkill(
        "---\nname: weekly-report\ndescription: Use when the owner asks how the week went.\n---\n\n1. Read the log\n---\n2. Write\n",
        "weekly-report",
      ),
    ).toEqual({
      about: "Use when the owner asks how the week went.",
      steps: "1. Read the log\n---\n2. Write\n",
    });
  });

  it("shows a header that says more than that as it stands", () => {
    const header = "---\nallowed-tools: Bash\nname: weekly-report\ndescription: Weekly\n---";
    expect(splitSkill(`${header}\n\n1. Read`, "weekly-report")).toEqual({
      about: header,
      steps: "1. Read",
    });
    expect(splitSkill("1. Read\n---\n2. Write", "weekly-report")).toEqual({
      about: "",
      steps: "1. Read\n---\n2. Write",
    });
  });

  it("shows every line that comes and goes", () => {
    expect(changedLines("- tea\n- short\n", "- coffee\n- short\n")).toEqual([
      "-- tea",
      "+- coffee",
      " - short",
    ]);
    expect(changedLines("- tea\n- short", null)).toEqual(["-- tea", "-- short"]);
  });
});
