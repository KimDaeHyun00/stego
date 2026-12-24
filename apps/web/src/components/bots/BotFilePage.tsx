import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import type { BotFileKind, BotId, EnvironmentId } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { MarkdownPage } from "./MarkdownPage";

/** The two documents every bot has; it can have many skills. */
export type BotDocument = Exclude<BotFileKind, "skill">;

export const BOT_FILE_NAME: Record<BotDocument, string> = {
  soul: "SOUL.md",
  memory: "MEMORY.md",
};
const BOT_FILES = ["soul", "memory"] as const;

export interface BotFileState {
  /** The bytes on disk when the editor last read or successfully wrote them. */
  readonly disk: string;
  /** The owner's working text; equal to disk outside an edit. */
  readonly draft: string;
  readonly editing: boolean;
  readonly saving: boolean;
  /** The disk moved under the open editor and the last save was refused. */
  readonly conflict: boolean;
}

function freshFile(content: string): BotFileState {
  return { disk: content, draft: content, editing: false, saving: false, conflict: false };
}

/** The bot's two documents, read once and written back without losing what the bot wrote. */
export function useBotFiles(environmentId: EnvironmentId, botId: BotId) {
  const gt = useGT();
  const readBotFile = useAtomCommand(serverEnvironment.readBotFile, {
    label: "bot file read",
    reportFailure: false,
  });
  const writeBotFile = useAtomCommand(serverEnvironment.writeBotFile, {
    label: "bot file write",
    reportFailure: false,
  });
  const [files, setFiles] = useState<Partial<Record<BotDocument, BotFileState>>>({});

  const patch = (file: BotDocument, change: (current: BotFileState) => BotFileState) => {
    setFiles((current) => {
      const entry = current[file];
      return entry === undefined ? current : { ...current, [file]: change(entry) };
    });
  };

  const load = useEffectEvent(() => {
    let cancelled = false;
    for (const file of BOT_FILES) {
      void readBotFile({ environmentId, input: { id: botId, file } }).then((result) => {
        if (cancelled) return;
        if (result._tag !== "Success") {
          if (!isAtomCommandInterrupted(result)) {
            toastManager.add({ type: "error", title: gt`Could not read the bot's files` });
          }
          return;
        }
        setFiles((current) => ({ ...current, [file]: freshFile(result.value.content) }));
      });
    }
    return () => {
      cancelled = true;
    };
  });

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- reads the bot's documents once per session; no live channel exists for file content, so the read is a fetch, not a subscription
  useEffect(() => load(), []);

  const write = async (
    file: BotDocument,
    content: string,
    baseContent: string,
  ): Promise<boolean> => {
    patch(file, (entry) => ({ ...entry, saving: true }));
    const result = await writeBotFile({
      environmentId,
      input: { id: botId, file, content, baseContent },
    });
    if (result._tag !== "Success") {
      patch(file, (entry) => ({ ...entry, saving: false }));
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not save ${BOT_FILE_NAME[file]}`,
          description: error instanceof Error ? error.message : gt`An error occurred.`,
        });
      }
      return false;
    }
    if (result.value.conflict) {
      patch(file, (entry) => ({ ...entry, saving: false, conflict: true }));
      return false;
    }
    // The write landed exactly what was sent; anything typed since stays dirty for the next save.
    patch(file, (entry) => ({ ...entry, saving: false, disk: content }));
    return true;
  };

  // Text still on its way to disk. The next save waits for it and builds on it: racing it would
  // read the owner's own words as someone else's change.
  const sending = useRef<
    Partial<
      Record<BotDocument, { readonly content: string; readonly landed: Promise<boolean> } | null>
    >
  >({});

  /** Saves with optimistic concurrency. True means nothing blocks closing the sheet: the text
   * landed, there was nothing to write, or the owner is leaving a conflicted draft they can see.
   * False keeps the sheet open with the conflict or error visible. */
  const save = async (file: BotDocument): Promise<boolean> => {
    const current = files[file];
    if (current === undefined || current.conflict) return true;
    const { draft, disk } = current;
    const before = sending.current[file] ?? null;
    if (draft === (before?.content ?? disk)) return before?.landed ?? true;
    const landed =
      before === null
        ? write(file, draft, disk)
        : before.landed.then((there) => write(file, draft, there ? before.content : disk));
    const entry = { content: draft, landed };
    sending.current[file] = entry;
    const done = await landed;
    if (sending.current[file] === entry) sending.current[file] = null;
    return done;
  };

  return {
    files,
    patch,
    save,
    saveAll: () => Promise.all(BOT_FILES.map((file) => save(file))),
    reload: async (file: BotDocument) => {
      const result = await readBotFile({ environmentId, input: { id: botId, file } });
      if (result._tag !== "Success") return;
      const { content } = result.value;
      patch(file, (entry) => ({ ...freshFile(content), editing: entry.editing }));
    },
    overwrite: async (file: BotDocument) => {
      const current = files[file];
      if (current === undefined) return;
      const content = current.draft;
      patch(file, (entry) => ({ ...entry, saving: true }));
      const result = await writeBotFile({
        environmentId,
        input: { id: botId, file, content },
      });
      if (result._tag !== "Success") {
        patch(file, (entry) => ({ ...entry, saving: false }));
        toastManager.add({ type: "error", title: gt`Could not save ${BOT_FILE_NAME[file]}` });
        return;
      }
      patch(file, (entry) => ({ ...entry, saving: false, conflict: false, disk: content }));
    },
  };
}

/** One document the bot reads before every turn, shown as a page and edited in place. */
export function BotFilePage({
  file,
  state,
  readOnly,
  onModeChange,
  onDraftChange,
  onSave,
  onReload,
  onOverwrite,
}: {
  readonly file: BotDocument;
  readonly state: BotFileState | null;
  readonly readOnly: boolean;
  readonly onModeChange: (editing: boolean) => void;
  readonly onDraftChange: (draft: string) => void;
  readonly onSave: () => void;
  readonly onReload: () => void;
  readonly onOverwrite: () => void;
}) {
  const gt = useGT();
  const name = BOT_FILE_NAME[file];
  if (state === null) {
    return (
      <div
        role="status"
        aria-label={gt`Loading ${{ name }}`}
        className="flex flex-1 flex-col gap-3 px-4 py-5"
      >
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    );
  }
  const status = state.saving
    ? gt`Saving…`
    : state.draft !== state.disk
      ? gt`Unsaved changes`
      : state.editing
        ? gt`Saves when you leave the text`
        : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MarkdownPage
        id={`bot-file-${file}`}
        name={name}
        text={state.disk}
        draft={state.draft}
        editing={state.editing}
        readOnly={readOnly}
        status={status}
        notice={
          state.conflict ? (
            <div
              role="alert"
              className="mx-4 mt-2 flex shrink-0 flex-col gap-2.5 rounded-xl border border-warning/45 bg-card px-3 py-2.5 text-xs leading-5 transition-[opacity,translate] duration-350 ease-drawer starting:-translate-y-1 starting:opacity-0 motion-reduce:transition-none"
            >
              <p className="text-foreground">
                {file === "memory"
                  ? gt`The bot updated this file while you were editing.`
                  : gt`This file changed while you were editing.`}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="xs" variant="outline" onClick={onReload}>
                  <T>Reload file</T>
                </Button>
                <Button size="xs" variant="outline" onClick={onOverwrite}>
                  <T>Keep my version</T>
                </Button>
              </div>
            </div>
          ) : null
        }
        onModeChange={onModeChange}
        onDraftChange={onDraftChange}
        onLeave={onSave}
      />
      <p className="shrink-0 border-t border-border/60 px-4 py-3 text-xs leading-5 text-pretty text-muted-foreground">
        <T>
          The bot reads this before every turn and can edit it too. If it changed while you were
          writing, you choose which version stays.
        </T>
      </p>
    </div>
  );
}
