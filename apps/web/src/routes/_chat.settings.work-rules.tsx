import { createFileRoute } from "@tanstack/react-router";

import { WorkRulesSettings } from "../components/settings/WorkRulesSettings";

export const Route = createFileRoute("/_chat/settings/work-rules")({
  component: WorkRulesSettings,
});
