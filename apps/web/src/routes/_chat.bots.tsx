import { createFileRoute } from "@tanstack/react-router";

import { BotsPage, type BotsSearch } from "../components/bots/BotsPage";

const param = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

export const Route = createFileRoute("/_chat/bots")({
  validateSearch: (raw: Record<string, unknown>): BotsSearch => ({
    environment: param(raw.environment),
    bot: param(raw.bot),
    task: param(raw.task),
    panel:
      raw.panel === "work" || raw.panel === "changes" || raw.panel === "activity"
        ? raw.panel
        : undefined,
    create: raw.create === true ? true : undefined,
    chart: raw.chart === true ? true : undefined,
    recipe: param(raw.recipe),
    settings: raw.settings === true ? true : undefined,
    action: raw.action === "rename" || raw.action === "copy" ? raw.action : undefined,
    swarm: param(raw.swarm),
    member: param(raw.member),
  }),
  component: BotsPage,
});
