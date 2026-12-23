import type { BotRecipe } from "./botRecipes";

/** A bot as the creation dialog shows it, before there is one. */
export interface NewBot {
  readonly id: string;
  /** Null for one its owner describes from nothing. */
  readonly recipe: BotRecipe | null;
  readonly name: string;
  readonly purpose: string;
  readonly avatarHue: number;
  readonly planGate: boolean;
  /** Whether it starts at its recipe's time by itself. */
  readonly routineOn: boolean;
  /** Whether it is made with the rest of its team. */
  readonly joins: boolean;
}

/** What its owner changed. The rest keeps following the recipe. */
export type NewBotChange = Partial<Omit<NewBot, "id" | "recipe">>;
