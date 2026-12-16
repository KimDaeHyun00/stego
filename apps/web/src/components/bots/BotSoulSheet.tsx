import type { Bot, BotFileKind, EnvironmentId } from "@stego-dev/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import ChatMarkdown from "../ChatMarkdown";
import { RightPanelSheet } from "../RightPanelSheet";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";

interface FileState {
  /** The bytes on disk when the editor last read or successfully wrote them. */
  readonly disk: string;
  /** The owner's working text; equal to disk outside an edit. */
  readonly draft: string;
  readonly editing: boolean;
  readonly saving: boolean;
  /** The disk moved under the open editor and the last save was refused. */
  readonly conflict: boolean;
}

const FILE_LABEL: Record<BotFileKind, string> = {
  soul: "SOUL.md",
  memory: "MEMORY.md",
};

function BotFileCard({
  file,
  state,
  onModeChange,
  onDraftChange,
  onSave,
  onReload,
  onOverwrite,
}: {
  readonly file: BotFileKind;
  readonly state: FileState | null;
  readonly onModeChange: (editing: boolean) => void;
  readonly onDraftChange: (draft: string) => void;
  readonly onSave: () => void;
  readonly onReload: () => void;
  readonly onOverwrite: () => void;
}) {
  const gt = useGT();
  if (state === null) {
    return (
      <div className="rounded-xl border border-border/60 p-4">
        <p className="font-mono text-xs text-muted-foreground">{FILE_LABEL[file]}</p>
        <p className="mt-3 text-sm text-muted-foreground">
          <T>Loading…</T>
        </p>
      </div>
    );
  }

  const dirty = state.draft !== state.disk;
  return (
    <section className="rounded-xl border border-border/60">
      <header className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <span className="font-mono text-xs font-medium text-foreground">{FILE_LABEL[file]}</span>
        {state.saving ? (
          <span className="text-2xs text-muted-foreground">
            <T>Saving…</T>
          </span>
        ) : dirty ? (
          <span className="text-2xs text-muted-foreground">
            <T>Unsaved changes</T>
          </span>
        ) : null}
        <span className="flex-1" />
        <ToggleGroup
          aria-label={gt`View for ${FILE_LABEL[file]}`}
          variant="segmented"
          size="sm"
          value={[state.editing ? "edit" : "read"]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "edit" || next === "read") {
              onModeChange(next === "edit");
            }
          }}
        >
          <Toggle value="read">
            <T>Read</T>
          </Toggle>
          <Toggle value="edit">
            <T>Edit</T>
          </Toggle>
        </ToggleGroup>
      </header>
      {state.conflict ? (
        <div role="alert" className="border-b border-border/60 px-3 py-2 text-xs">
          <p className="text-foreground">
            {file === "memory"
              ? gt`The bot updated this file while you were editing.`
              : gt`This file changed while you were editing.`}
          </p>
          <div className="mt-2 flex gap-2">
            <Button size="xs" variant="outline" onClick={onReload}>
              <T>Reload file</T>
            </Button>
            <Button size="xs" variant="outline" onClick={onOverwrite}>
              <T>Keep my version</T>
            </Button>
          </div>
        </div>
      ) : null}
      {state.editing ? (
        <textarea
          aria-label={gt`Edit ${FILE_LABEL[file]}`}
          className="block max-h-[50vh] min-h-48 w-full resize-y rounded-b-xl bg-transparent px-3 py-2 font-mono text-xs leading-relaxed text-foreground outline-none"
          value={state.draft}
          onChange={(event) => onDraftChange(event.currentTarget.value)}
          onBlur={onSave}
          spellCheck={false}
        />
      ) : (
        <div className="max-h-[50vh] overflow-y-auto px-3 py-2 text-sm text-foreground/95">
          {state.disk.trim().length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground">
              <T>This file is empty.</T>
            </p>
          ) : (
            <ChatMarkdown
              text={state.disk}
              previewMarkdownFences
              cwd={undefined}
              isStreaming={false}
              streamingId={`bot-file-${file}`}
              lineBreaks
            />
          )}
        </div>
      )}
    </section>
  );
}

export function BotSoulSheet({
  environmentId,
  bot,
  open,
  onClose,
  animationDurationMs,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly animationDurationMs: number;
}) {
  const gt = useGT();
  const readBotFile = useAtomCommand(serverEnvironment.readBotFile, {
    label: "bot file read",
    reportFailure: false,
  });
  const writeBotFile = useAtomCommand(serverEnvironment.writeBotFile, {
    label: "bot file write",
    reportFailure: false,
  });
  const [files, setFiles] = useState<Partial<Record<BotFileKind, FileState>>>({});
  const closePendingRef = useRef(false);

  const patchFile = (file: BotFileKind, patch: (current: FileState) => FileState) => {
    setFiles((current) => {
      const entry = current[file];
      if (entry === undefined) return current;
      return { ...current, [file]: patch(entry) };
    });
  };

  const loadFiles = useEffectEvent(() => {
    let cancelled = false;
    for (const file of ["soul", "memory"] as const) {
      void readBotFile({ environmentId, input: { id: bot.id, file } }).then((result) => {
        if (cancelled) return;
        if (result._tag !== "Success") {
          if (!isAtomCommandInterrupted(result)) {
            toastManager.add({ type: "error", title: gt`Could not read the bot's files` });
          }
          return;
        }
        setFiles((current) => ({
          ...current,
          [file]: {
            disk: result.value.content,
            draft: result.value.content,
            editing: false,
            saving: false,
            conflict: false,
          },
        }));
      });
    }
    return () => {
      cancelled = true;
    };
  });

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- reads the documents each time the sheet opens or shows a different bot
  useEffect(() => {
    if (!open) return;
    return loadFiles();
    // The sheet remounts per bot and environment, so opening is the only reload trigger.
  }, [open]);

  /** Saves one file with optimistic concurrency. True means nothing blocks closing the sheet:
   * the text landed, there was nothing to write, or the owner is abandoning a conflicted draft
   * they can see. False keeps the sheet open with the conflict or error visible. */
  const saveFile = async (file: BotFileKind): Promise<boolean> => {
    const current = files[file];
    if (current === undefined) return true;
    if (current.conflict) return true;
    if (current.draft === current.disk) return true;
    const content = current.draft;
    const baseContent = current.disk;
    patchFile(file, (entry) => ({ ...entry, saving: true }));
    const result = await writeBotFile({
      environmentId,
      input: { id: bot.id, file, content, baseContent },
    });
    if (result._tag !== "Success") {
      patchFile(file, (entry) => ({ ...entry, saving: false }));
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not save ${FILE_LABEL[file]}`,
          description: error instanceof Error ? error.message : gt`An error occurred.`,
        });
      }
      return false;
    }
    if (result.value.conflict) {
      patchFile(file, (entry) => ({ ...entry, saving: false, conflict: true }));
      return false;
    }
    // The write landed exactly what was sent; anything typed since stays dirty for the next save.
    patchFile(file, (entry) => ({ ...entry, saving: false, disk: content }));
    return true;
  };

  const reloadFile = async (file: BotFileKind) => {
    const result = await readBotFile({ environmentId, input: { id: bot.id, file } });
    if (result._tag !== "Success") return;
    const content = result.value.content;
    patchFile(file, (entry) => ({
      ...entry,
      disk: content,
      draft: content,
      saving: false,
      conflict: false,
    }));
  };

  const overwriteFile = async (file: BotFileKind) => {
    const current = files[file];
    if (current === undefined) return;
    const content = current.draft;
    patchFile(file, (entry) => ({ ...entry, saving: true }));
    const result = await writeBotFile({
      environmentId,
      input: { id: bot.id, file, content },
    });
    if (result._tag !== "Success") {
      patchFile(file, (entry) => ({ ...entry, saving: false }));
      toastManager.add({ type: "error", title: gt`Could not save ${FILE_LABEL[file]}` });
      return;
    }
    patchFile(file, (entry) => ({ ...entry, saving: false, conflict: false, disk: content }));
  };

  const requestClose = () => {
    const kinds = ["soul", "memory"] as const;
    const dirty = kinds.filter((file) => {
      const entry = files[file];
      return entry !== undefined && entry.draft !== entry.disk && !entry.conflict;
    });
    if (dirty.length === 0) {
      onClose();
      return;
    }
    closePendingRef.current = true;
    void Promise.all(dirty.map((file) => saveFile(file))).then((outcomes) => {
      if (!closePendingRef.current) return;
      closePendingRef.current = false;
      if (outcomes.every(Boolean)) {
        onClose();
      }
    });
  };

  return (
    <RightPanelSheet open={open} onClose={requestClose} animationDurationMs={animationDurationMs}>
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-2 border-b border-border/60 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-foreground">
              <T>Soul and memory</T>
            </h2>
            <p className="truncate text-xs text-muted-foreground">
              {gt`How ${{ bot: bot.name }} introduces itself and what it has learned`}
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" aria-label={gt`Close`} onClick={requestClose}>
            <XIcon className="size-4" />
          </Button>
        </header>
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
          <p className="text-xs leading-relaxed text-muted-foreground">
            <T>
              The bot reads these documents at the start of every turn and can edit them itself.
              Saving over a change the bot just made is refused rather than silently losing one
              side.
            </T>
          </p>
          {(["soul", "memory"] as const).map((file) => {
            const state = files[file];
            return (
              <BotFileCard
                key={`${bot.id}:${file}`}
                file={file}
                state={state ?? null}
                onModeChange={(editing) => patchFile(file, (entry) => ({ ...entry, editing }))}
                onDraftChange={(draft) => patchFile(file, (entry) => ({ ...entry, draft }))}
                onSave={() => void saveFile(file)}
                onReload={() => void reloadFile(file)}
                onOverwrite={() => void overwriteFile(file)}
              />
            );
          })}
        </div>
      </div>
    </RightPanelSheet>
  );
}
