import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, WorkflowRun } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestConfirmDialog } from "../../confirmDialog";
import { reportBotActionFailure } from "./BotDetailHeader";

/** Stop and resume, where the run's own state says they apply. */
export function useSwarmRunActions(run: WorkflowRun, environmentId: EnvironmentId) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const cancel = useAtomCommand(serverEnvironment.cancelWorkflowRun, {
    label: "master swarm cancel",
    reportFailure: false,
  });
  const resume = useAtomCommand(serverEnvironment.resumeWorkflowRun, {
    label: "master swarm resume",
    reportFailure: false,
  });
  const canCancel = useAtomValue(serverEnvironment.cancelWorkflowRun.permissionAtom(environmentId));
  const canResume = useAtomValue(serverEnvironment.resumeWorkflowRun.permissionAtom(environmentId));
  const target = { environmentId, input: { runId: run.runId } };

  const stopRun = async () => {
    if (busy) return;
    setBusy(true);
    const confirmed = await (requestConfirmDialog(
      gt`Stop ${{ title: run.title }}? Its agents stop and the run cannot be resumed.`,
      { variant: "destructive", confirmLabel: gt`Stop` },
    ) ?? Promise.resolve(false));
    if (!confirmed) {
      setBusy(false);
      return;
    }
    const result = await cancel(target);
    setBusy(false);
    reportBotActionFailure(result, gt`Could not stop the run`);
  };
  const resumeRun = async () => {
    if (busy) return;
    setBusy(true);
    const result = await resume(target);
    setBusy(false);
    reportBotActionFailure(result, gt`Could not resume the run`);
  };

  return {
    busy,
    disabled: busy || run.retired,
    stop: (run.status === "running" || run.status === "waiting") && canCancel ? stopRun : null,
    resume: run.status === "paused" && canResume ? resumeRun : null,
  };
}
