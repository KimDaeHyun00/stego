import type { BotTask, EnvironmentId } from "@stego-dev/contracts";
import { useGT } from "gt-react";
import { FileIcon } from "lucide-react";
import { use, useState } from "react";

import { useAssetUrls } from "~/assets/assetUrls";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import type { BotOutgoing } from "~/state/bots";
import { isFileAttachment, isImageAttachment, type ChatAttachment } from "~/types";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { BotFilesContext } from "./BotFiles";

type MessageFile = {
  readonly id: string;
  readonly name: string;
  readonly image: boolean;
  readonly url: string | null;
  /** Absent for a document no panel can show yet. */
  readonly onOpen?: (() => void) | undefined;
};

const documentClassName =
  "inline-flex max-w-60 items-center gap-1.5 glass-panel rounded-lg px-2.5 py-1.5 text-xs text-foreground";

/** Shows a document the server has in the bot's right panel. */
function useOpenDocument() {
  const botFiles = use(BotFilesContext);
  return (attachment: ChatAttachment | undefined) =>
    botFiles === null || attachment === undefined || !isFileAttachment(attachment)
      ? undefined
      : () => useRightPanelStore.getState().openAttachment(botFiles.threadRef, attachment);
}

function MessageFiles({
  files,
  align = "end",
}: {
  readonly files: ReadonlyArray<MessageFile>;
  /** The owner's own messages sit at the end of the line. */
  readonly align?: "start" | "end";
}) {
  const gt = useGT();
  const [preview, setPreview] = useState<ExpandedImagePreview | null>(null);
  const images = files.filter((file) => file.image);
  const documents = files.filter((file) => !file.image);
  return (
    <>
      {images.length > 0 ? (
        <div className={cn("flex max-w-full flex-wrap gap-1.5", align === "end" && "justify-end")}>
          {images.map((file, index) => (
            <button
              key={file.id}
              type="button"
              disabled={file.url === null}
              aria-label={gt`Open ${{ name: file.name }}`}
              onClick={() =>
                setPreview({
                  images: images.map((image) => ({ src: image.url, name: image.name })),
                  index,
                })
              }
              className="group/image relative h-36 max-w-60 min-w-24 cursor-zoom-in overflow-hidden rounded-xl border border-border/60 bg-muted outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
            >
              {file.url === null ? null : (
                <img
                  src={file.url}
                  alt={file.name}
                  className="size-full object-cover transition-[opacity,scale] duration-300 ease-out starting:opacity-0 motion-reduce:transition-none motion-safe:group-hover/image:scale-103"
                />
              )}
            </button>
          ))}
        </div>
      ) : null}
      {documents.length > 0 ? (
        <div className={cn("flex max-w-full flex-wrap gap-1.5", align === "end" && "justify-end")}>
          {documents.map((file) => {
            const label = (
              <>
                <FileIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
                <span className="truncate">{file.name}</span>
              </>
            );
            return file.onOpen === undefined ? (
              <span key={file.id} className={documentClassName}>
                {label}
              </span>
            ) : (
              <button
                key={file.id}
                type="button"
                aria-label={gt`Open ${{ name: file.name }}`}
                onClick={file.onOpen}
                className={cn(
                  documentClassName,
                  "cursor-pointer outline-hidden hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      ) : null}
      {preview === null ? null : (
        <ExpandedImageDialog preview={preview} onClose={() => setPreview(null)} />
      )}
    </>
  );
}

/** Files the server already has. */
export function StoredAttachments({
  attachments,
  environmentId,
  align = "end",
}: {
  readonly attachments: NonNullable<BotTask["attachments"]>;
  readonly environmentId: EnvironmentId;
  readonly align?: "start" | "end";
}) {
  const openDocument = useOpenDocument();
  const images = attachments.filter(isImageAttachment);
  const urls = useAssetUrls(
    environmentId,
    images.map((image) => ({ _tag: "attachment" as const, attachmentId: image.id })),
  );
  const urlById = new Map(images.map((image, index) => [image.id, urls[index] ?? null] as const));
  return (
    <MessageFiles
      align={align}
      files={attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        image: urlById.has(attachment.id),
        url: urlById.get(attachment.id) ?? null,
        onOpen: openDocument(attachment),
      }))}
    />
  );
}

/** Images show as images. A message sent from here keeps its local previews, so none reload. */
export function BotMessageAttachments({
  task,
  outgoing,
  environmentId,
}: {
  readonly task: BotTask | null;
  readonly outgoing: BotOutgoing | null;
  readonly environmentId: EnvironmentId;
}) {
  const openDocument = useOpenDocument();
  if (outgoing !== null) {
    return (
      <MessageFiles
        files={outgoing.attachments.map((attachment, index) => ({
          id: attachment.id,
          name: attachment.name,
          image: attachment.type === "image",
          url: attachment.type === "image" ? attachment.previewUrl : null,
          // The server keeps the order the files were sent in.
          onOpen: openDocument(task?.attachments?.[index]),
        }))}
      />
    );
  }
  if (task?.attachments === undefined || task.attachments.length === 0) return null;
  return <StoredAttachments attachments={task.attachments} environmentId={environmentId} />;
}
