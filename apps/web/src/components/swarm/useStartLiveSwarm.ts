import { useAtomValue } from "@effect/atom-react";
import { settlePromise } from "@stego-dev/client-runtime/state/runtime";
import type { Bot, EnvironmentId, LiveSwarm, LiveSwarmStartInput } from "@stego-dev/contracts";
import { useGT } from "gt-react";

import { releaseDraftAttachments } from "~/lib/attachmentUploadQueue";
import type { BotDraft } from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { reportBotActionFailure } from "../bots/BotDetailHeader";
import { newSwarmIdempotencyKey } from "../bots/masterSwarm.logic";
import { uploadedAttachments } from "../bots/useBotDelivery";
import { useBotProviders } from "../bots/useBotProviders";
import { toastManager } from "../ui/toast";

/** Starts a live swarm, its files first. Null when it did not start, after saying why. */
export function useStartLiveSwarm(environmentId: EnvironmentId) {
  const gt = useGT();
  const start = useAtomCommand(serverEnvironment.startLiveSwarm, {
    label: "live swarm start",
    reportFailure: false,
  });
  return async (
    input: Omit<LiveSwarmStartInput, "attachments">,
    files: BotDraft["attachments"],
  ): Promise<LiveSwarm | null> => {
    const uploads = await settlePromise(() => uploadedAttachments(environmentId, files));
    if (uploads._tag !== "Success" || uploads.value === null) {
      toastManager.add({ type: "error", title: gt`A file could not be uploaded.` });
      return null;
    }
    const attachments = uploads.value;
    const result = await start({
      environmentId,
      input: { ...input, ...(attachments.length === 0 ? {} : { attachments }) },
    });
    if (result._tag !== "Success") {
      reportBotActionFailure(result, gt`Could not start the swarm.`);
      return null;
    }
    releaseDraftAttachments(files);
    for (const file of files) if (file.type === "image") URL.revokeObjectURL(file.previewUrl);
    return result.value.swarm;
  };
}

/** `/stgswarm` in a conversation with the master. Resolves to false when it could not start. */
export function useSwarmFromChat({
  bot,
  environmentId,
  onStarted,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly onStarted: (swarm: LiveSwarm) => void;
}) {
  const gt = useGT();
  const start = useStartLiveSwarm(environmentId);
  const canStart = useAtomValue(serverEnvironment.startLiveSwarm.permissionAtom(environmentId));
  const { loaded, noneConnected } = useBotProviders(environmentId, bot.projectId);
  return async (goal: string, files: BotDraft["attachments"]): Promise<boolean> => {
    const said = goal.trim();
    const problem =
      said === ""
        ? gt`Add a goal after /stgswarm to start a swarm.`
        : bot.archivedAt !== null
          ? gt`This bot is archived. Unarchive it to hand the swarm work.`
          : !canStart
            ? gt`You do not have permission to start a swarm on this environment.`
            : !loaded
              ? gt`Still loading available models. Try again in a moment.`
              : noneConnected
                ? gt`No models are connected, so the swarm cannot run yet.`
                : null;
    if (problem !== null) {
      toastManager.add({ type: "warning", title: problem });
      return false;
    }
    const swarm = await start(
      { botId: bot.id, goal: said, clientRequestId: newSwarmIdempotencyKey() },
      files,
    );
    if (swarm === null) return false;
    onStarted(swarm);
    return true;
  };
}
