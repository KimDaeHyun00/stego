import { ProviderDriverKind } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";

const stego = (command: "model" | "plan" | "side" | "swarm") => ({
  id: `slash:${command}`,
  type: "slash-command" as const,
  command,
  label: `/stg${command}`,
  description: "",
});
const antigravity = ProviderDriverKind.make("antigravity");
const native = (name: string, description = "") => ({
  id: `provider:${name}`,
  type: "provider-slash-command" as const,
  provider: antigravity,
  command: { name },
  label: `/${name}`,
  description,
});
const skill = (name: string) => ({
  id: `skill:${name}`,
  type: "skill" as const,
  provider: antigravity,
  skill: { name, path: `/skills/${name}`, enabled: true },
  label: `/skill:${name}`,
  description: "",
});
const labels = (items: ReadonlyArray<{ readonly label: string }>) =>
  items.map(({ label }) => label);

describe("searchSlashCommandItems", () => {
  const items = [stego("swarm"), stego("plan"), native("swarm"), native("goal", "Swarm to a goal")];

  it("puts the provider's exact name before Stego's, and keeps each owner's rows together", () => {
    // By score alone `/goal`, found through its description, comes after `/stgswarm`.
    expect(labels(searchSlashCommandItems(items, "swarm"))).toEqual([
      "/swarm",
      "/goal",
      "/stgswarm",
    ]);
  });

  it("finds Stego's commands by either name, and all of them by their prefix", () => {
    expect(labels(searchSlashCommandItems(items, "plan"))).toEqual(["/stgplan"]);
    expect(labels(searchSlashCommandItems(items, "stg")).toSorted()).toEqual([
      "/stgplan",
      "/stgswarm",
    ]);
  });
});

it("offers only skills and the model picker after the message start", () => {
  const items = [stego("model"), stego("plan"), stego("side"), native("goal"), skill("tdd")];
  expect(labels(slashCommandItemsForPromptPosition(items, false))).toEqual([
    "/stgmodel",
    "/skill:tdd",
  ]);
  expect(slashCommandItemsForPromptPosition(items, true)).toEqual(items);
});
