import type { BotFace } from "./BotAvatar";
import { botCharacter, botCharacters } from "./botCharacters";
import type { SwarmJobState } from "./botSwarmRun.logic";

/** A worker is a thread, not a bot, so it borrows a character: its own, and never the master's. */
export function swarmWorkerHue(index: number, masterHue: number): number {
  const master = botCharacter(masterHue).hue;
  const others = botCharacters.filter((character) => character.hue !== master);
  return others[Math.max(0, index) % others.length]!.hue;
}

const faces: Record<SwarmJobState, BotFace> = {
  planned: "idle",
  waiting: "cooldown",
  working: "working",
  held: "cooldown",
  done: "happy",
  failed: "failed",
  blocked: "blocked",
  cut: "idle",
  dropped: "cooldown",
};

export const swarmWorkerFace = (state: SwarmJobState): BotFace => faces[state];
