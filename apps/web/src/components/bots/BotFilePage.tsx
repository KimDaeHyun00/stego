import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import type { BotId, EnvironmentId } from "@stego-dev/contracts";
import { maskMarkdownFrontmatter } from "@stego-dev/shared/markdownFrontmatter";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { reportBotActionFailure } from "./BotDetailHeader";
import {
  BOT_FILE_NAME,
  isSkillKey,
  skillKey,
  skillName,
  type BotFileKey,
} from "./botKnowledge.logic";
import { MarkdownPage } from "./MarkdownPage";

const fileName = (file: BotFileKey) => (isSkillKey(file) ? skillName(file) : BOT_FILE_NAME[file]);
const fileInput = (file: BotFileKey) =>
  isSkillKey(file) ? { file: "skill" as const, skill: skillName(file) } : { file };
/** Writing an empty skill deletes it, and that is asked about first. */
const isEmptied = (file: BotFileKey, text: string) => isSkillKey(file) && text.trim() === "";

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

/**
 * What a bot keeps, written back without losing a change made meanwhile. Its two documents are read
 * at once, a skill when it is opened.
 */
export function useBotFiles(environmentId: EnvironmentId, botId: BotId, opened?: BotFileKey) {
  const gt = useGT();
  const readBotFile = useAtomCommand(serverEnvironment.readBotFile, {
    label: "bot file read",
    reportFailure: false,
  });
  const writeBotFile = useAtomCommand(serverEnvironment.writeBotFile, {
    label: "bot file write",
    reportFailure: false,
  });
  const [files, setFiles] = useState<Partial<Record<BotFileKey, BotFileState>>>({});

  const patch = (file: BotFileKey, change: (current: BotFileState) => BotFileState) => {
    setFiles((current) => {
      const entry = current[file];
      return entry === undefined ? current : { ...current, [file]: change(entry) };
    });
  };

  /** Reads a file anew. What the owner typed and has not saved stays. */
  const load = (file: BotFileKey) =>
    readBotFile({ environmentId, input: { id: botId, ...fileInput(file) } }).then((result) => {
      if (result._tag !== "Success") {
        if (!isAtomCommandInterrupted(result)) {
          toastManager.add({ type: "error", title: gt`Could not read the bot's files` });
        }
        return;
      }
      const { content } = result.value;
      setFiles((current) => {
        const entry = current[file];
        return entry !== undefined && entry.draft !== entry.disk
          ? current
          : { ...current, [file]: { ...freshFile(content), editing: entry?.editing ?? false } };
      });
    });

  const loadFirst = useEffectEvent(() => {
    void load("soul");
    void load("memory");
    if (opened !== undefined && isSkillKey(opened)) void load(opened);
  });
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- reads the bot's documents once per session; no live channel exists for file content, so the read is a fetch, not a subscription
  useEffect(() => loadFirst(), []);

  const write = async (
    file: BotFileKey,
    content: string,
    baseContent: string,
  ): Promise<boolean> => {
    patch(file, (entry) => ({ ...entry, saving: true }));
    const result = await writeBotFile({
      environmentId,
      input: { id: botId, ...fileInput(file), content, baseContent },
    });
    if (result._tag !== "Success") {
      patch(file, (entry) => ({ ...entry, saving: false }));
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not save ${fileName(file)}`,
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
      Record<BotFileKey, { readonly content: string; readonly landed: Promise<boolean> } | null>
    >
  >({});

  /** Saves with optimistic concurrency. True means nothing blocks closing the sheet: the text
   * landed, there was nothing to write, or the owner is leaving a conflicted draft they can see.
   * False keeps the sheet open with the conflict or error visible. */
  const save = async (file: BotFileKey): Promise<boolean> => {
    const current = files[file];
    if (current === undefined || current.conflict || isEmptied(file, current.draft)) return true;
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
    load,
    patch,
    save,
    saveAll: () => Promise.all((Object.keys(files) as BotFileKey[]).map((file) => save(file))),
    deleteSkill: async (name: string) => {
      const result = await writeBotFile({
        environmentId,
        input: { id: botId, file: "skill", skill: name, content: "" },
      });
      if (result._tag !== "Success") {
        reportBotActionFailure(result, gt`Could not delete the skill.`);
        return;
      }
      // Without its draft, closing the sheet cannot write it back.
      setFiles((current) => ({ ...current, [skillKey(name)]: undefined }));
    },
    reload: async (file: BotFileKey) => {
      const result = await readBotFile({
        environmentId,
        input: { id: botId, ...fileInput(file) },
      });
      if (result._tag !== "Success") return;
      const { content } = result.value;
      patch(file, (entry) => ({ ...freshFile(content), editing: entry.editing }));
    },
    overwrite: async (file: BotFileKey) => {
      const current = files[file];
      if (current === undefined || isEmptied(file, current.draft)) return;
      const content = current.draft;
      patch(file, (entry) => ({ ...entry, saving: true }));
      const result = await writeBotFile({
        environmentId,
        input: { id: botId, ...fileInput(file), content },
      });
      if (result._tag !== "Success") {
        patch(file, (entry) => ({ ...entry, saving: false }));
        toastManager.add({ type: "error", title: gt`Could not save ${fileName(file)}` });
        return;
      }
      patch(file, (entry) => ({ ...entry, saving: false, conflict: false, disk: content }));
    },
  };
}

/** One text the bot goes by, shown as a page and edited in place. */
export function BotFilePage({
  file,
  state,
  asks,
  readOnly,
  onModeChange,
  onDraftChange,
  onSave,
  onReload,
  onOverwrite,
}: {
  readonly file: BotFileKey;
  readonly state: BotFileState | null;
  /** The bot asks before it changes a file; on an older server it just does. */
  readonly asks: boolean;
  readonly readOnly: boolean;
  readonly onModeChange: (editing: boolean) => void;
  readonly onDraftChange: (draft: string) => void;
  readonly onSave: () => void;
  readonly onReload: () => void;
  readonly onOverwrite: () => void;
}) {
  const gt = useGT();
  const name = fileName(file);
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
        // The header of a skill is for the machine; the list shows what it says.
        text={isSkillKey(file) ? maskMarkdownFrontmatter(state.disk) : state.disk}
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
              <p className="text-foreground">{gt`This file changed while you were editing.`}</p>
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
        {isSkillKey(file) ? (
          <T>The bot reads this when the work fits.</T>
        ) : !asks ? (
          <T>
            The bot reads this before every turn and can edit it too. If it changed while you were
            writing, you choose which version stays.
          </T>
        ) : file === "soul" ? (
          <T>
            The bot reads this before every turn and works and talks the way it says here. It
            suggests changes in the chat, and you decide.
          </T>
        ) : (
          <T>
            The bot reads this before every turn. It suggests changes in the chat, and you decide.
          </T>
        )}
      </p>
    </div>
  );
}
