import { T, useGT } from "gt-react";
import { EyeIcon, PencilIcon } from "lucide-react";
import type { ReactNode } from "react";

import { WholeText } from "../chat/ApprovalText";
import ChatMarkdown from "../ChatMarkdown";
import { Segmented } from "../Segmented";

/** A Markdown text to read, and to change in place where the owner may. */
export function MarkdownPage({
  id,
  name,
  text,
  draft,
  maxLength,
  editing,
  readOnly,
  asWritten = false,
  status = null,
  notice = null,
  onModeChange,
  onDraftChange,
  onLeave,
}: {
  /** Tells it from the other Markdown on the screen. */
  readonly id: string;
  readonly name: string;
  /** What there is to read. */
  readonly text: string;
  readonly draft: string;
  readonly maxLength?: number;
  readonly editing: boolean;
  readonly readOnly: boolean;
  /** Shows every character instead of drawn Markdown, which leaves comments out. For an approval. */
  readonly asWritten?: boolean;
  readonly status?: string | null;
  /** Stands between the switch and the text. */
  readonly notice?: ReactNode;
  readonly onModeChange: (editing: boolean) => void;
  readonly onDraftChange: (draft: string) => void;
  /** The owner has left the text they were writing. */
  readonly onLeave?: () => void;
}) {
  const gt = useGT();
  return (
    <>
      {readOnly ? null : (
        <div className="flex shrink-0 items-center gap-3 px-4 pt-3 pb-1">
          <Segmented
            label={gt`View for ${name}`}
            value={editing ? "edit" : "read"}
            options={[
              { value: "read", label: gt`Read`, icon: EyeIcon },
              { value: "edit", label: gt`Edit`, icon: PencilIcon },
            ]}
            onChange={(mode) => onModeChange(mode === "edit")}
          />
          {status === null ? null : (
            <span
              key={status}
              role="status"
              className="ms-auto min-w-0 truncate text-xs text-muted-foreground motion-safe:animate-label-in"
            >
              {status}
            </span>
          )}
        </div>
      )}
      {notice}
      {editing ? (
        <textarea
          aria-label={gt`Edit ${name}`}
          className="min-h-0 w-full flex-1 resize-none bg-transparent px-4 py-3 font-mono text-xs leading-5 text-foreground outline-hidden"
          value={draft}
          maxLength={maxLength}
          readOnly={readOnly}
          onChange={(event) => onDraftChange(event.currentTarget.value)}
          onBlur={onLeave}
          spellCheck={false}
        />
      ) : (
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto px-4 py-3 text-sm text-foreground">
          {text.trim() === "" ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              <T>This file is empty.</T>
            </p>
          ) : asWritten ? (
            <p className="text-xs leading-5 whitespace-pre-wrap wrap-anywhere">
              <WholeText text={text} />
            </p>
          ) : (
            <ChatMarkdown
              text={text}
              previewMarkdownFences
              cwd={undefined}
              isStreaming={false}
              streamingId={id}
              lineBreaks
            />
          )}
        </div>
      )}
    </>
  );
}
