import { useAtomValue } from "@effect/atom-react";
import { clampFileAttachmentUploadBytes } from "@stego-dev/client-runtime/state/attachments";
import type { EnvironmentId } from "@stego-dev/contracts";

import { useStableCallback } from "~/hooks/useStableCallback";
import { releaseDraftAttachment, startAttachmentUpload } from "~/lib/attachmentUploadQueue";
import { getBotDraft, patchBotDraft } from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { prepareBotAttachments } from "./BotAttachments";

/** The files of one draft: whether it can have any, taking them in, and letting one go. */
export function useBotAttachments({
  environmentId,
  draftKey,
  locked,
}: {
  readonly environmentId: EnvironmentId;
  readonly draftKey: string;
  readonly locked: boolean;
}) {
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const capabilities = serverConfig?.environment.capabilities;
  const enabled = capabilities?.botTaskAttachments === true;
  const maxFileBytes = capabilities?.fileAttachments?.maxUploadBytes ?? null;
  const stagingLimit = maxFileBytes === null ? null : clampFileAttachmentUploadBytes(maxFileBytes);

  const stage = useStableCallback(async (files: File[]) => {
    if (!enabled || locked || files.length === 0) return;
    // Captured before the first await: compression is slow, and the attachments belong to the
    // draft that was open when the files arrived.
    const key = draftKey;
    const current = getBotDraft(key);
    if (current.preparing || current.sending) return;
    patchBotDraft(key, { preparing: true });
    await (async () => {
      const staged = await prepareBotAttachments(files, stagingLimit, current.attachments.length);
      if (staged.length === 0) return;
      patchBotDraft(key, { attachments: [...getBotDraft(key).attachments, ...staged] });
      for (const attachment of staged) startAttachmentUpload({ environmentId, image: attachment });
    })().finally(() => {
      patchBotDraft(key, { preparing: false });
    });
  });

  const remove = useStableCallback((attachmentId: string) => {
    const current = getBotDraft(draftKey);
    const target = current.attachments.find((attachment) => attachment.id === attachmentId);
    if (!target) return;
    releaseDraftAttachment(target);
    if (target.type === "image") URL.revokeObjectURL(target.previewUrl);
    patchBotDraft(draftKey, {
      attachments: current.attachments.filter((attachment) => attachment.id !== attachmentId),
    });
  });

  return { enabled, stage, remove };
}
