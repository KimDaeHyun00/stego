import { createFileRoute } from "@tanstack/react-router";

import { BotsPage, type BotsSearch } from "../components/bots/BotsPage";

export const Route = createFileRoute("/_chat/bots")({
  validateSearch: (raw: Record<string, unknown>): BotsSearch => ({
    bot: typeof raw.bot === "string" && raw.bot.trim() ? raw.bot : undefined,
  }),
  component: BotsPage,
});
