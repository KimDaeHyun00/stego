import { createFileRoute } from "@tanstack/react-router";

import { workRecordSearchFromUrl } from "../components/workRecord/workRecord.logic";
import { WorkRecordPage } from "../components/workRecord/WorkRecordPage";

export const Route = createFileRoute("/_chat/work-record")({
  validateSearch: workRecordSearchFromUrl,
  component: WorkRecordPage,
});
