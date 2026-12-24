import { useAtomValue } from "@effect/atom-react";
import type { AtomCommandResult } from "@stego-dev/client-runtime/state/runtime";
import type { EnvironmentId, LiveSwarm, LiveSwarmId, ModelSelection } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { useState, type MouseEvent } from "react";

import { openContextMenu } from "~/contextMenuActions";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestConfirmDialog } from "../../confirmDialog";
import { reportBotActionFailure } from "../bots/BotDetailHeader";
import { isRunning } from "./liveSwarm.logic";
import { forgetSeenPosts } from "./swarmSeen";

/** What the owner can do to a swarm and its members. Each one says so when it did not work. */
export function useLiveSwarmActions(environmentId: EnvironmentId, swarmId: LiveSwarmId) {
  const gt = useGT();
  const [busy, setBusy] = useState<string | null>(null);
  const control = useAtomCommand(serverEnvironment.controlLiveSwarm, {
    label: "live swarm control",
    reportFailure: false,
  });
  const controlMember = useAtomCommand(serverEnvironment.controlLiveSwarmMember, {
    label: "live swarm member control",
    reportFailure: false,
  });
  const canOperate = useAtomValue(serverEnvironment.controlLiveSwarm.permissionAtom(environmentId));

  /** `key` names the button that waits, so only that one turns. */
  const run = async <Value, Failure>(
    key: string,
    action: () => Promise<AtomCommandResult<Value, Failure>>,
    failure: string,
  ): Promise<boolean> => {
    if (busy !== null) return false;
    setBusy(key);
    const result = await action().finally(() => setBusy(null));
    if (result._tag === "Success") return true;
    reportBotActionFailure(result, failure);
    return false;
  };
  const confirmed = (question: string, confirmLabel: string) =>
    requestConfirmDialog(question, { variant: "destructive", confirmLabel }) ??
    Promise.resolve(false);

  return {
    busy,
    canOperate,
    approve: () =>
      run(
        "approve",
        () => control({ environmentId, input: { swarmId, action: "approve" } }),
        gt`Could not start the team`,
      ),
    stop: () =>
      run(
        "stop",
        () => control({ environmentId, input: { swarmId, action: "stop" } }),
        gt`Could not pause the swarm`,
      ),
    resume: () =>
      run(
        "resume",
        () => control({ environmentId, input: { swarmId, action: "resume" } }),
        gt`Could not let the swarm go on`,
      ),
    remove: async (title: string) =>
      (await confirmed(
        gt`Delete ${{ title }}? Its board and everything its members wrote are gone for good. Files they changed stay as they are.`,
        gt({ context: "verb, remove for good" })`Delete`,
      )) &&
      run(
        "delete",
        async () => {
          const result = await control({ environmentId, input: { swarmId, action: "delete" } });
          if (result._tag === "Success") forgetSeenPosts(swarmId);
          return result;
        },
        gt`Could not delete the swarm`,
      ),
    interrupt: (handle: string) =>
      run(
        `interrupt:${handle}`,
        () => controlMember({ environmentId, input: { swarmId, handle, action: "interrupt" } }),
        gt`Could not stop this member`,
      ),
    retry: (handle: string) =>
      run(
        `retry:${handle}`,
        () => controlMember({ environmentId, input: { swarmId, handle, action: "retry" } }),
        gt`Could not let this member try again`,
      ),
    retire: async (handle: string, name: string) =>
      (await confirmed(
        gt`Take ${{ name }} off the team? Its work so far stays, and the captain hands out what is left.`,
        gt`Take off the team`,
      )) &&
      run(
        `retire:${handle}`,
        () => controlMember({ environmentId, input: { swarmId, handle, action: "retire" } }),
        gt`Could not take this member off the team`,
      ),
    changeModel: (handle: string, modelSelection: ModelSelection) =>
      run(
        `model:${handle}`,
        () =>
          controlMember({
            environmentId,
            input: { swarmId, handle, action: "model", modelSelection },
          }),
        gt`Could not change the model`,
      ),
  };
}

export type LiveSwarmActions = ReturnType<typeof useLiveSwarmActions>;

/** What a right click on a swarm in a list offers: what the head of its page does. */
export function useLiveSwarmMenu(
  environmentId: EnvironmentId,
  swarm: LiveSwarm,
  onRemoved?: () => void,
) {
  const gt = useGT();
  const actions = useLiveSwarmActions(environmentId, swarm.id);
  const canPause = isRunning(swarm) || swarm.status === "awaiting_approval";
  const disabled = actions.busy !== null || !actions.canOperate;
  return (event: MouseEvent) =>
    openContextMenu(event, [
      ...(canPause
        ? [
            {
              label: gt({ context: "button that halts a whole swarm" })`Pause`,
              disabled,
              run: () => void actions.stop(),
            },
          ]
        : []),
      ...(swarm.status === "stopped"
        ? [
            {
              label: gt({ context: "button that lets a paused swarm go on" })`Go on`,
              disabled,
              run: () => void actions.resume(),
            },
          ]
        : []),
      {
        label: gt({ context: "verb, remove for good" })`Delete`,
        destructive: true,
        // One at work has to be paused first.
        disabled: disabled || canPause,
        separatorBefore: canPause || swarm.status === "stopped",
        run: () =>
          void actions.remove(swarm.title).then((removed) => {
            if (removed) onRemoved?.();
          }),
      },
    ]);
}
