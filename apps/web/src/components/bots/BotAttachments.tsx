import type { EnvironmentId, ScopedThreadRef } from "@stego-dev/contracts";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@stego-dev/contracts";
import {
  clampFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "@stego-dev/client-runtime/state/attachments";
import { msg, useGT, useMessages } from "gt-react";
import { FileIcon, XIcon } from "lucide-react";
import { useRef } from "react";

import type {
  ComposerFileAttachment,
  ComposerImageAttachment,
  DraftId,
} from "~/composerDraftStore";
import { useComposerDraftStore, useComposerThreadDraft } from "~/composerDraftStore";
import { m } from "~/i18n/messages";
import {
  releaseDraftAttachment,
  startAttachmentUpload,
  useAttachmentUploadStore,
} from "~/lib/attachmentUploadQueue";
import { attachmentUploadFailureText } from "~/lib/attachmentUploadState";
import { MAX_COMPRESSIBLE_SOURCE_BYTES, prepareImageForAttachment } from "~/lib/imageCompression";
import { cn, randomUUID } from "~/lib/utils";
import {
  countQuestionAttachments,
  holdQuestionAttachmentPreparation,
  questionAttachmentDraftId,
  useQuestionAttachmentPreparation,
} from "~/questionAttachments";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { RefreshIcon } from "../ui/refresh-icon";
import { toastManager } from "../ui/toast";
import { ComposerAttachButton, ComposerAttachInput } from "../chat/ComposerAttachmentStrip";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  normalizeComposerImageFileMimeType,
} from "../chat/composerAttachmentFiles";

type BotAttachment = ComposerImageAttachment | ComposerFileAttachment;

export async function prepareBotAttachments(
  files: File[],
  fileStagingLimit: number | null,
  existingCount: number,
): Promise<BotAttachment[]> {
  const staged: BotAttachment[] = [];
  for (const file of files) {
    const fileKind = classifyComposerAttachmentFile(file);
    if (existingCount + staged.length >= PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
      toastManager.add({
        type: "error",
        title: m(
          msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} files per message.`,
        ),
      });
      break;
    }
    if (fileKind === "unsupported-image") {
      toastManager.add({
        type: "error",
        title: m(
          msg`'${{ name: file.name }}' is not a supported image type. Attach GIF, HEIC, HEIF, JPEG, PNG, or WebP images.`,
        ),
      });
      continue;
    }
    if (fileKind === "image") {
      const normalized = normalizeComposerImageFileMimeType(file);
      if (normalized.size === 0) {
        toastManager.add({
          type: "error",
          title: m(msg`'${{ name: file.name }}' could not be read as an image.`),
        });
        continue;
      }
      if (normalized.size > MAX_COMPRESSIBLE_SOURCE_BYTES) {
        toastManager.add({
          type: "error",
          title: m(msg`'${{ name: file.name }}' is too large to attach, even after compression.`),
        });
        continue;
      }
      let prepared: Awaited<ReturnType<typeof prepareImageForAttachment>>;
      try {
        prepared = await prepareImageForAttachment(normalized, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES);
      } catch {
        toastManager.add({
          type: "error",
          title: m(msg`'${{ name: file.name }}' could not be read as an image.`),
        });
        continue;
      }
      if (!prepared.ok) {
        toastManager.add({
          type: "error",
          title: m(msg`'${{ name: file.name }}' could not be read as an image.`),
        });
        continue;
      }
      staged.push({
        type: "image",
        id: randomUUID(),
        name: prepared.file.name || "image",
        mimeType: prepared.file.type,
        sizeBytes: prepared.file.size,
        previewUrl: URL.createObjectURL(prepared.file),
        file: prepared.file,
      });
      continue;
    }
    if (fileStagingLimit === null || file.size > fileStagingLimit) {
      toastManager.add({
        type: "error",
        title:
          fileStagingLimit === null
            ? m(msg("This server does not support file attachments."))
            : fileAttachmentTooLargeMessage(file.name, fileStagingLimit, m),
      });
      continue;
    }
    if (file.size <= 0) {
      toastManager.add({
        type: "error",
        title: m(msg`'${{ name: file.name }}' is empty or could not be read.`),
      });
      continue;
    }
    const mimeType = composerFileAttachmentMimeType(file);
    const attachmentFile =
      file.type === mimeType
        ? file
        : new File([file], file.name, { type: mimeType, lastModified: file.lastModified });
    staged.push({
      type: "file",
      id: randomUUID(),
      name: attachmentFile.name || "file",
      mimeType,
      sizeBytes: attachmentFile.size,
      file: attachmentFile,
    });
  }
  return staged;
}

function UploadingLabel() {
  const gt = useGT();
  return <>{gt`Uploading…`}</>;
}

export function BotAttachmentPreviews({
  attachments,
  locked,
  environmentId,
  removeAttachment,
  draftTarget,
}: {
  readonly attachments: readonly BotAttachment[];
  readonly locked: boolean;
  readonly environmentId: EnvironmentId;
  readonly removeAttachment: (id: string) => void;
  readonly draftTarget?: DraftId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const uploadsByImageId = useAttachmentUploadStore((state) => state.uploadsByImageId);
  if (attachments.length === 0) return null;
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      {attachments.map((attachment) => {
        const upload = uploadsByImageId[attachment.id];
        const failure =
          upload?.status === "failed" ? attachmentUploadFailureText(upload, messages) : null;
        return (
          <div
            key={attachment.id}
            className={cn(
              "relative flex size-16 items-center justify-center overflow-hidden rounded-lg border border-border/80 bg-background",
              failure !== null && "max-sm:h-24 max-sm:w-24",
            )}
          >
            {attachment.type === "image" ? (
              <img
                src={attachment.previewUrl}
                alt={attachment.name}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center gap-0.5 px-1 text-center">
                <FileIcon className="size-4 text-muted-foreground" aria-hidden />
                <span className="w-full truncate text-3xs text-secondary-label">
                  {attachment.name}
                </span>
              </div>
            )}
            {upload?.status === "uploading" ? (
              <span className="absolute inset-x-0 bottom-0 bg-background/80 text-center text-3xs text-secondary-label">
                <UploadingLabel />
              </span>
            ) : null}
            {failure !== null ? (
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    className="absolute inset-x-0 bottom-0 flex items-center justify-center bg-destructive/90 py-0.5 text-white max-sm:min-h-11"
                    aria-label={gt`Retry upload for ${{ name: attachment.name }}`}
                    disabled={locked}
                    onClick={() => {
                      if (attachment.file) {
                        startAttachmentUpload({
                          environmentId,
                          image: attachment,
                          force: true,
                          ...(draftTarget ? { draftTarget } : {}),
                        });
                      }
                    }}
                  />
                }
                label={failure}
              >
                <RefreshIcon className="size-3" aria-hidden />
              </SharedTooltipTrigger>
            ) : null}
            <Button
              type="button"
              variant="media-close"
              size="icon-xs"
              className="absolute right-1 top-1 after:absolute after:-inset-2 after:content-['']"
              disabled={locked}
              onClick={() => removeAttachment(attachment.id)}
              aria-label={gt`Remove ${{ name: attachment.name }}`}
            >
              <XIcon />
            </Button>
          </div>
        );
      })}
    </div>
  );
}

export function BotQuestionAttachments({
  threadRef,
  requestId,
  questionId,
  questionIds,
  maxFileBytes,
  disabled,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly requestId: string;
  readonly questionId: string;
  readonly questionIds: readonly string[];
  readonly maxFileBytes: number | null;
  readonly disabled: boolean;
}) {
  const { environmentId, threadId } = threadRef;
  const target = questionAttachmentDraftId(environmentId, threadId, requestId, questionId);
  const draft = useComposerThreadDraft(target);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const preparing = useQuestionAttachmentPreparation((state) => (state.counts[target] ?? 0) > 0);
  const locked = disabled || preparing;
  const attachments: BotAttachment[] = [...draft.images, ...draft.files];
  const stage = async (files: File[]) => {
    if (locked || !files.length) return;
    if ((useQuestionAttachmentPreparation.getState().counts[target] ?? 0) > 0) return;
    const keys = questionIds.map((id) =>
      questionAttachmentDraftId(environmentId, threadId, requestId, id),
    );
    const count = countQuestionAttachments(keys);
    const hold = holdQuestionAttachmentPreparation(target);
    await (async () => {
      const prepared = await prepareBotAttachments(
        files,
        maxFileBytes === null ? null : clampFileAttachmentUploadBytes(maxFileBytes),
        count,
      );
      const store = useComposerDraftStore.getState();
      for (const attachment of prepared) {
        if (!hold.owns()) {
          if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
          continue;
        }
        const added =
          attachment.type === "image"
            ? store.addImage(target, attachment)
            : store
                .addFiles(target, [attachment], { appendReference: false })
                .committedIds.includes(attachment.id);
        if (added) startAttachmentUpload({ environmentId, image: attachment, draftTarget: target });
      }
    })().finally(() => {
      hold.release();
    });
  };
  const removeAttachment = (id: string) => {
    const attachment = attachments.find((a) => a.id === id);
    if (!attachment) return;
    releaseDraftAttachment(attachment);
    const store = useComposerDraftStore.getState();
    if (attachment.type === "image") store.removeImage(target, id);
    else store.removeFile(target, id);
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:[&>button]:min-h-11 max-sm:[&>button]:min-w-11">
      <ComposerAttachInput ref={fileInputRef} onPickFiles={(files) => void stage(files)} />
      {!locked ? <ComposerAttachButton onOpenPicker={() => fileInputRef.current?.click()} /> : null}
      <BotAttachmentPreviews
        environmentId={environmentId}
        attachments={attachments}
        locked={locked}
        removeAttachment={removeAttachment}
        draftTarget={target}
      />
    </div>
  );
}
