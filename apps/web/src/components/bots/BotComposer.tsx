import { useAtomValue } from "@effect/atom-react";
import type {
  Bot,
  BotTask,
  BotTaskEnqueueInput,
  ChatAttachment,
  EnvironmentId,
  ModelSelection,
} from "@stego-dev/contracts";
import { getProviderAttachmentLimitError } from "@stego-dev/contracts";
import { clampFileAttachmentUploadBytes } from "@stego-dev/client-runtime/state/attachments";
import { settlePromise, squashAtomCommandFailure } from "@stego-dev/client-runtime/state/runtime";
import { serializeComposerFileLink } from "@stego-dev/shared/composerTrigger";
import { useGT, useMessages } from "gt-react";
import {
  ChevronDownIcon,
  ClipboardListIcon,
  MessageSquareIcon,
  WaypointsIcon,
  XIcon,
} from "lucide-react";
import {
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type RefObject,
} from "react";

import {
  collapseExpandedComposerCursor,
  composerSubmissionIntentForKey,
  detectComposerTrigger,
  expandCollapsedComposerCursor,
  extendReplacementRangeForTrailingSpace,
  isPathSuggestionCurrent,
  type ComposerTrigger,
} from "~/composer-logic";
import { useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  refreshExpiredAttachmentUploads,
  releaseDraftAttachment,
  startAttachmentUpload,
} from "~/lib/attachmentUploadQueue";
import { cn } from "~/lib/utils";
import { basenameOfPath } from "~/pierre-icons";
import {
  botComposerDraftKey,
  botComposerParentKey,
  botComposerReplyKey,
  getBotDraft,
  patchBotDraft,
  useBotComposerDraft,
  useBotComposerKind,
} from "~/state/bots";
import { useComposerPathSearch } from "~/state/queries";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { useDictationShortcut } from "~/speech/useDictationShortcut";
import { useEnvironmentSpeechInput } from "~/speech/useEnvironmentSpeechInput";
import { TextFieldSpeechControls } from "~/speech/useTextFieldSpeech";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import {
  ComposerCommandMenu,
  composerSuggestionOptionId,
  type ComposerCommandItem,
} from "../chat/ComposerCommandMenu";
import { DeferredComposerCommandMenuLayer } from "../chat/ComposerCommandMenuLayer";
import { ComposerAttachButton, ComposerAttachInput } from "../chat/ComposerAttachmentStrip";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import {
  HARNESS_SLASH_COMMANDS,
  expandHarnessSlashCommand,
  isHarnessSlashCommand,
  parseSwarmSlashCommand,
} from "../chat/harnessSlashCommands";
import { BotAttachmentPreviews, prepareBotAttachments } from "./BotAttachments";
import { BotModelPicker } from "./BotModelPicker";

/** The bot composer: the thread composer's surface over the per-bot keyed ephemeral draft store. */
export function BotComposer({
  bot,
  environmentId,
  cwd,
  disabled,
  canSetModel,
  onSetModel,
  onSend,
  onStartSwarm,
  editorRef,
  replyTo = null,
  replyStale = false,
  onCancelReply,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly disabled: boolean;
  readonly canSetModel: boolean;
  readonly onSetModel: (value: ModelSelection | null) => Promise<void>;
  readonly onSend: (input: BotTaskEnqueueInput) => Promise<boolean>;
  readonly onStartSwarm?: ((goal: string) => Promise<boolean>) | undefined;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  /** The waiting question this composer answers; null composes a plain chat or task. */
  readonly replyTo?: BotTask | null;
  /** The answered-elsewhere state: the draft survives, but sending must not silently re-target. */
  readonly replyStale?: boolean | undefined;
  readonly onCancelReply?: (() => void) | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const isMaster = bot.role === "master";
  const canStartSwarm = isMaster && onStartSwarm !== undefined;
  const parentKey = botComposerParentKey(environmentId, bot.id);
  const [selectedKind, setKind] = useBotComposerKind(parentKey);
  const [swarmModeBotId, setSwarmModeBotId] = useState<string | null>(null);
  const isSwarmMode = replyTo === null && canStartSwarm && swarmModeBotId === bot.id;
  // An answer is always tracked work: kind switching does not exist while the question is open.
  const kind = replyTo !== null ? ("task" as const) : selectedKind;
  const composerMode: "chat" | "task" | "swarm" = isSwarmMode ? "swarm" : kind;
  const draftKey =
    replyTo !== null
      ? botComposerReplyKey(environmentId, bot.id, replyTo.id)
      : botComposerDraftKey(environmentId, bot.id, kind);
  const draft = useBotComposerDraft(draftKey);
  const settings = useEnvironmentSettings(environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const { resolvedTheme } = useTheme();
  const formRef = useRef<HTMLFormElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [composerMenuAnchor, setComposerMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);

  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const capabilities = serverConfig?.environment.capabilities;
  const attachmentsEnabled = capabilities?.botTaskAttachments === true;
  const maxFileAttachmentBytes = capabilities?.fileAttachments?.maxUploadBytes ?? null;
  const fileStagingLimit =
    maxFileAttachmentBytes !== null ? clampFileAttachmentUploadBytes(maxFileAttachmentBytes) : null;

  const cursor = draft.cursor;

  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const locked = disabled || draft.sending || draft.preparing || replyStale;

  const pathTriggerActive = trigger?.kind === "path";
  const workspaceEntries = useComposerPathSearch(
    {
      environmentId,
      cwd: pathTriggerActive ? cwd : null,
      query: pathTriggerActive ? trigger.query : null,
    },
    messages,
  );

  const menuItems: ComposerCommandItem[] = (() => {
    if (!trigger) return [];
    if (trigger.kind === "path") {
      if (cwd === null) return [];
      return workspaceEntries.entries.map((entry) => ({
        id: `path:${entry.kind}:${entry.path}`,
        type: "path" as const,
        path: entry.path,
        pathKind: entry.kind,
        searchTarget: workspaceEntries.searchedTarget,
        label: basenameOfPath(entry.path).normalize("NFC"),
        description: entry.path.slice(0, Math.max(0, entry.path.lastIndexOf("/"))).normalize("NFC"),
      }));
    }
    if (trigger.kind === "slash-command") {
      const promptStartItems: Array<Extract<ComposerCommandItem, { type: "slash-command" }>> =
        replyTo === null && trigger.rangeStart === 0
          ? [
              ...(canStartSwarm
                ? [
                    {
                      id: "slash:swarm",
                      type: "slash-command" as const,
                      command: "swarm" as const,
                      label: "/swarm",
                      description: gt`Start a parallel multi-agent swarm from this message`,
                    },
                  ]
                : []),
              ...HARNESS_SLASH_COMMANDS.map((entry) => ({
                id: `slash:${entry.command}`,
                type: "slash-command" as const,
                command: entry.command,
                label: entry.slashLabel,
                description: messages(entry.description),
              })),
            ]
          : [];
      const builtins: Array<Extract<ComposerCommandItem, { type: "slash-command" }>> = [
        ...promptStartItems,
        {
          id: "slash:model",
          type: "slash-command" as const,
          command: "model" as const,
          label: "/model",
          description: gt`Choose the model this bot uses`,
        },
        {
          id: "slash:task",
          type: "slash-command" as const,
          command: "task" as const,
          label: "/task",
          description: gt`Switch to a tracked task`,
        },
        {
          id: "slash:chat",
          type: "slash-command" as const,
          command: "chat" as const,
          label: "/chat",
          description: gt`Switch to a plain message`,
        },
      ];
      const query = trigger.query.trim().toLowerCase();
      return builtins.filter(
        (item) =>
          (query.length === 0 ||
            item.label.slice(1).startsWith(query) ||
            item.label.slice(1).includes(query) ||
            item.description.toLowerCase().includes(query)) &&
          (item.command !== "model" || canSetModel) &&
          ((item.command !== "task" && item.command !== "chat") || replyTo === null),
      );
    }
    return [];
  })();

  const menuOpen = trigger !== null && !locked;
  const activeItem =
    menuItems.find((item) => item.id === highlightedItemId) ?? menuItems[0] ?? null;
  const listId = `bot-composer-suggestions-${bot.id}`;

  const applyReplacement = (rangeStart: number, rangeEnd: number, replacement: string) => {
    const current = getBotDraft(draftKey);
    const nextText = current.text.slice(0, rangeStart) + replacement + current.text.slice(rangeEnd);
    const nextCursor = collapseExpandedComposerCursor(nextText, rangeStart + replacement.length);
    patchBotDraft(draftKey, { text: nextText, cursor: nextCursor });
    setTrigger(null);
    setHighlightedItemId(null);
  };

  const switchMode = (next: "chat" | "task" | "swarm") => {
    if (next === "swarm") {
      if (!canStartSwarm || replyTo !== null) return;
      setSwarmModeBotId(bot.id);
      setTrigger(null);
      setHighlightedItemId(null);
      return;
    }
    setSwarmModeBotId(null);
    if (next !== kind) {
      setKind(next);
    }
    setTrigger(null);
    setHighlightedItemId(null);
  };

  const onSelectItem = useStableCallback((item: ComposerCommandItem) => {
    const snapshot = editorRef.current?.readSnapshot();
    const latestText = snapshot?.value ?? getBotDraft(draftKey).text;
    const latestTrigger = detectComposerTrigger(
      latestText,
      snapshot?.expandedCursor ?? expandCollapsedComposerCursor(latestText, latestText.length),
    );
    if (item.type === "path") {
      // Revalidate against the live editor text: a stale menu pick must not land in the wrong place.
      if (!isPathSuggestionCurrent(item.searchTarget, latestTrigger, environmentId, cwd)) return;
      if (latestTrigger === null) return;
      applyReplacement(
        latestTrigger.rangeStart,
        latestTrigger.rangeEnd,
        `${serializeComposerFileLink(item.path)} `,
      );
      requestAnimationFrame(() => editorRef.current?.focusAtEnd());
      return;
    }
    if (item.type === "slash-command") {
      if (latestTrigger?.kind !== "slash-command") return;
      const command = item.command;
      if (command === "swarm" || isHarnessSlashCommand(command)) {
        const replacement = `/${command} `;
        const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
          latestText,
          latestTrigger.rangeEnd,
          replacement,
        );
        applyReplacement(latestTrigger.rangeStart, replacementRangeEnd, replacement);
        requestAnimationFrame(() => editorRef.current?.focusAtEnd());
        return;
      }
      // The trigger text is part of the original draft; it leaves with the command, and the
      // destination kind's own draft comes back untouched.
      applyReplacement(latestTrigger.rangeStart, latestTrigger.rangeEnd, "");
      if (command === "model") {
        setModelPickerOpen(true);
      } else if (command === "task" || command === "chat") {
        switchMode(command);
      }
      requestAnimationFrame(() => editorRef.current?.focusAtEnd());
    }
  });

  const stageFiles = useStableCallback(async (files: File[]) => {
    if (!attachmentsEnabled || locked || files.length === 0) return;
    // Captured before the first await: compression is slow, and the attachments belong to the
    // kind whose draft was open when the files arrived.
    const key = draftKey;
    const current = getBotDraft(key);
    if (current.preparing || current.sending) return;
    patchBotDraft(key, { preparing: true });
    await (async () => {
      const staged = await prepareBotAttachments(
        files,
        fileStagingLimit,
        current.attachments.length,
      );
      if (staged.length === 0) return;
      patchBotDraft(key, { attachments: [...getBotDraft(key).attachments, ...staged] });
      for (const attachment of staged) startAttachmentUpload({ environmentId, image: attachment });
    })().finally(() => {
      patchBotDraft(key, { preparing: false });
    });
  });

  const removeAttachment = useStableCallback((attachmentId: string) => {
    const current = getBotDraft(draftKey);
    const target = current.attachments.find((attachment) => attachment.id === attachmentId);
    if (!target) return;
    releaseDraftAttachment(target);
    if (target.type === "image") URL.revokeObjectURL(target.previewUrl);
    patchBotDraft(draftKey, {
      attachments: current.attachments.filter((attachment) => attachment.id !== attachmentId),
    });
  });

  const speechInput = useEnvironmentSpeechInput({
    environmentId,
    projectId: bot.projectId,
    ownerKey: draftKey,
    disabled: locked,
    readDraft: () => {
      const text = editorRef.current?.readSnapshot().value ?? getBotDraft(draftKey).text;
      return {
        text,
        selection: editorRef.current?.readSelectionRange() ?? {
          start: text.length,
          end: text.length,
        },
      };
    },
    commitDraft: (text, selection) => {
      patchBotDraft(draftKey, {
        text,
        cursor: collapseExpandedComposerCursor(text, selection.end),
      });
      requestAnimationFrame(() => editorRef.current?.focusAt(selection.end));
    },
  });
  const shortcutLabel = useDictationShortcut({
    keybindings,
    speech: speechInput,
    disabled: locked,
    terminalOpen: false,
    modelPickerOpen,
    targetRef: formRef,
  });
  const speech = { ...speechInput, shortcutLabel };

  const performSend = useStableCallback(async (textOverride?: string) => {
    // The whole snapshot is captured synchronously: the kind's key, its text and its files all
    // belong together even if the user switches kinds while the uploads finish.
    const key = draftKey;
    const sendKind = kind;
    const snapshot = getBotDraft(key);
    const rawPrompt = (textOverride ?? snapshot.text).trim();
    if (rawPrompt.length === 0 || snapshot.sending || locked) return;
    if (replyTo === null && canStartSwarm) {
      const swarmSlash = parseSwarmSlashCommand(rawPrompt);
      if (swarmSlash !== null || isSwarmMode) {
        const goal = (swarmSlash !== null ? swarmSlash.goal : rawPrompt).trim();
        if (goal.length === 0) {
          toastManager.add({
            type: "warning",
            title: gt`Add a goal after /swarm to start a swarm.`,
          });
          return;
        }
        patchBotDraft(key, { sending: true });
        const settled = await settlePromise(() => onStartSwarm(goal));
        patchBotDraft(key, { sending: false });
        if (settled._tag !== "Success" || !settled.value) return;
        const current = getBotDraft(key);
        if (current.text.trim() === rawPrompt && current.attachments === snapshot.attachments) {
          patchBotDraft(key, { text: "", cursor: 0 });
          setTrigger(null);
        }
        setSwarmModeBotId(null);
        return;
      }
    }
    const attachments = snapshot.attachments;
    const limitError = getProviderAttachmentLimitError(attachments);
    if (limitError) {
      toastManager.add({ type: "error", title: limitError });
      return;
    }
    const promptToSend = replyTo === null ? expandHarnessSlashCommand(rawPrompt) : rawPrompt;
    patchBotDraft(key, { sending: true });
    const settled = await settlePromise(async () => {
      let uploaded: Array<Extract<ChatAttachment, { type: "image" | "file" }>> = [];
      if (attachments.length > 0) {
        await refreshExpiredAttachmentUploads({ environmentId, images: attachments });
        await awaitAttachmentUploads(attachments.map((attachment) => attachment.id));
        const result = getUploadedAttachments({ environmentId, images: attachments });
        // Null means an upload failed: nothing sends, nothing clears — the rows keep their retry.
        if (result === null) return false;
        uploaded = result.filter(
          (attachment): attachment is Extract<ChatAttachment, { type: "image" | "file" }> =>
            attachment.type === "image" || attachment.type === "file",
        );
      }
      const accepted = await onSend({
        botId: bot.id,
        prompt: promptToSend,
        kind: sendKind,
        ...(replyTo !== null ? { replyToTaskId: replyTo.id } : {}),
        ...(uploaded.length > 0 ? { attachments: uploaded } : {}),
      });
      if (!accepted) return false;
      // A draft the user edited mid-send keeps its new text; only the exact snapshot clears.
      const current = getBotDraft(key);
      if (current.text.trim() === rawPrompt && current.attachments === snapshot.attachments) {
        for (const attachment of snapshot.attachments) {
          releaseDraftAttachment(attachment);
          if (attachment.type === "image") URL.revokeObjectURL(attachment.previewUrl);
        }
        patchBotDraft(key, { text: "", cursor: 0, attachments: [] });
        setTrigger(null);
      }
      if (replyTo !== null) onCancelReply?.();
      return true;
    });
    patchBotDraft(key, { sending: false });
    if (settled._tag === "Failure") {
      const failure = squashAtomCommandFailure(settled);
      toastManager.add({
        type: "error",
        title: failure instanceof Error ? failure.message : gt`Could not send this message.`,
      });
    }
  });

  const submit = useStableCallback(() => {
    if (speech.blocksSubmission) {
      speech.submitAfterDictation((text) => void performSend(text));
      return;
    }
    void performSend();
  });

  const onChange = useStableCallback(
    (
      nextValue: string,
      nextCursor: number,
      expandedCursor: number,
      _cursorAdjacentToMention: boolean,
      _contextIds: string[],
      textChanged: boolean,
    ) => {
      if (textChanged) patchBotDraft(draftKey, { text: nextValue, cursor: nextCursor });
      else patchBotDraft(draftKey, { cursor: nextCursor });
      setTrigger(detectComposerTrigger(nextValue, expandedCursor));
    },
  );

  const onCommandKeyDown = useStableCallback((key: string, event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return false;
    const menuIsActive = menuOpen && menuItems.length > 0;
    if (key === "Escape") {
      if (!menuOpen) return false;
      setTrigger(null);
      setHighlightedItemId(null);
      return true;
    }
    if (menuIsActive && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      if (key === "ArrowDown" || key === "ArrowUp") {
        const index = menuItems.findIndex((item) => item.id === activeItem?.id);
        const step = key === "ArrowDown" ? 1 : -1;
        const next = menuItems[(index + step + menuItems.length) % menuItems.length];
        setHighlightedItemId(next?.id ?? null);
        return true;
      }
      // Enter or Tab accept the highlighted row; a pending file search never falls through to send.
      if ((key === "Enter" || key === "Tab") && activeItem) {
        onSelectItem(activeItem);
        return true;
      }
    }
    // A file search still in flight must not become an accidental send.
    if (key === "Enter" && pathTriggerActive && workspaceEntries.isPending) return true;
    const intent = composerSubmissionIntentForKey({
      event,
      keybindings,
      context: {},
      isSoftwareKeyboardOpen,
      isDraftThread: false,
      sendShortcut: settings.sendShortcut,
      prompt: getBotDraft(draftKey).text,
    });
    if (intent === "foreground") {
      submit();
      return true;
    }
    return false;
  });

  const onPaste = useStableCallback((event: ReactClipboardEvent<HTMLElement>) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0) return; // ordinary text paste stays untouched
    if (!attachmentsEnabled) return;
    event.preventDefault();
    void stageFiles(files);
  });

  const onDrop = useStableCallback((event: ReactDragEvent<HTMLElement>) => {
    // Dropping a file anywhere near the composer must never navigate the browser away.
    if (event.dataTransfer?.files.length) {
      event.preventDefault();
      if (attachmentsEnabled && !locked) void stageFiles(Array.from(event.dataTransfer.files));
    }
  });

  const placeholder =
    composerMode === "swarm"
      ? gt`Describe a goal to run as a parallel swarm…`
      : canStartSwarm
        ? gt`Message ${{ bot: bot.name }} · /swarm, /grill-me, /plan`
        : gt`Message ${{ bot: bot.name }} · /grill-me, /plan, /review`;

  return (
    <ComposerSurface.Shell
      style={{ "--chat-composer-glass-surface": "var(--card)" } as CSSProperties}
    >
      <ComposerSurface.Host className="focus-within:after:border-primary/60">
        {attachmentsEnabled ? (
          <ComposerAttachInput ref={fileInputRef} onPickFiles={(files) => void stageFiles(files)} />
        ) : null}
        <form
          ref={formRef}
          data-chat-composer-form="true"
          className={cn(composerMainSurfaceClassName(), "@container")}
          onDragOver={(event) => {
            if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
          }}
          onDrop={onDrop}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div data-chat-composer-main-surface="true">
            <div
              data-chat-composer-surface="true"
              className="rounded-2xl"
              data-inline-prompt={
                (replyTo === null &&
                  !draft.text.includes("\n") &&
                  draft.attachments.length === 0 &&
                  !draft.preparing &&
                  !speech.blocksSubmission &&
                  !speech.freezesEditor) ||
                undefined
              }
            >
              <ComposerSurface.Body
                ref={(node) => {
                  setComposerMenuAnchor(node);
                }}
                className="px-3.5 sm:px-4"
              >
                {replyTo !== null ? (
                  <div
                    className={cn(
                      "mb-2 flex items-center gap-2 rounded-lg py-1 pr-1 pl-2.5",
                      replyStale ? "bg-warning-surface" : "bg-foreground/5",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {replyStale
                        ? gt`Answered elsewhere. Cancel to write a normal message.`
                        : gt`Answering ${{ prompt: replyTo.prompt }}`}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={gt`Cancel reply`}
                      disabled={draft.sending}
                      onClick={() => onCancelReply?.()}
                    >
                      <XIcon aria-hidden />
                    </Button>
                  </div>
                ) : null}
                <div role="status" aria-atomic="true" className="sr-only">
                  {menuOpen && menuItems.length === 0
                    ? pathTriggerActive
                      ? workspaceEntries.isPending
                        ? gt`Searching workspace files...`
                        : gt`No matching files or folders.`
                      : gt`No matching command.`
                    : ""}
                </div>
                <DeferredComposerCommandMenuLayer open={menuOpen} anchor={composerMenuAnchor}>
                  <ComposerCommandMenu
                    listId={listId}
                    items={menuItems}
                    resolvedTheme={resolvedTheme}
                    isLoading={pathTriggerActive === true && workspaceEntries.isPending}
                    triggerKind={trigger?.kind ?? null}
                    activeItemId={activeItem?.id ?? null}
                    onHighlightedItemChange={setHighlightedItemId}
                    onSelect={onSelectItem}
                  />
                </DeferredComposerCommandMenuLayer>

                <BotAttachmentPreviews
                  attachments={draft.attachments}
                  locked={locked}
                  environmentId={environmentId}
                  removeAttachment={removeAttachment}
                />

                <ComposerPromptEditorTiptap
                  draftKey={draftKey}
                  editorRef={editorRef}
                  value={draft.text}
                  cursor={cursor}
                  richTextEnabled={settings.composerRichTextEnabled}
                  contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
                  skills={[]}
                  disabled={locked || speech.freezesEditor}

                  placeholder={placeholder}
                  ariaLabel={placeholder}
                  suggestionListId={menuOpen ? listId : undefined}
                  activeSuggestionId={
                    menuOpen && activeItem
                      ? composerSuggestionOptionId(listId, activeItem.id)
                      : undefined
                  }
                  onChange={onChange}
                  onPaste={onPaste}
                  onCommandKeyDown={onCommandKeyDown}
                />
              </ComposerSurface.Body>
              <ComposerSurface.Footer className="gap-1 px-2 @max-[26rem]:flex-wrap max-sm:[&_button[type=submit]]:min-h-11 max-sm:[&_button[type=submit]]:min-w-11 pointer-coarse:[&_button[type=submit]]:min-h-11 pointer-coarse:[&_button[type=submit]]:min-w-11 sm:px-3">
                {attachmentsEnabled ? (
                  <div data-composer-attach="">
                    <ComposerAttachButton
                      onOpenPicker={() => {
                        if (!locked) fileInputRef.current?.click();
                      }}
                    />
                  </div>
                ) : null}
                {replyTo === null ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="sm"
                          disabled={locked}
                          aria-label={gt({ context: "bot composer mode" })`Message or task`}
                        />
                      }
                    >
                      {composerMode === "swarm" ? (
                        <>
                          <WaypointsIcon
                            aria-hidden
                            className="hidden size-3.5 @max-[26rem]:block"
                          />
                          <span className="@max-[26rem]:hidden">
                            {gt({ context: "bot composer compact mode" })`Swarm`}
                          </span>
                        </>
                      ) : composerMode === "chat" ? (
                        <>
                          <MessageSquareIcon
                            aria-hidden
                            className="hidden size-3.5 @max-[26rem]:block"
                          />
                          <span className="@max-[26rem]:hidden">
                            {gt({ context: "bot composer compact mode" })`Chat`}
                          </span>
                        </>
                      ) : (
                        <>
                          <ClipboardListIcon
                            aria-hidden
                            className="hidden size-3.5 @max-[26rem]:block"
                          />
                          <span className="@max-[26rem]:hidden">
                            {gt({ context: "bot composer compact mode" })`Task`}
                          </span>
                        </>
                      )}
                      <ChevronDownIcon className="size-3 text-muted-foreground" aria-hidden />
                    </MenuTrigger>
                    <MenuPopup align="start" {...composerFloatingLayerProps}>
                      <MenuRadioGroup
                        value={composerMode}
                        onValueChange={(value) => switchMode(value as "chat" | "task" | "swarm")}
                      >
                        <MenuRadioItem value="chat">
                          {gt({ context: "bot composer mode" })`Chat`}
                        </MenuRadioItem>
                        <MenuRadioItem value="task">
                          {gt({ context: "bot composer mode" })`Task`}
                        </MenuRadioItem>
                        {canStartSwarm ? (
                          <MenuRadioItem value="swarm">
                            {gt({ context: "bot composer mode" })`Swarm`}
                          </MenuRadioItem>
                        ) : null}
                      </MenuRadioGroup>
                    </MenuPopup>
                  </Menu>
                ) : null}
                <span data-composer-spacer="" className="min-w-0 flex-1" />
                {canSetModel ? (
                  <span className="flex min-w-0 shrink items-center @max-[26rem]:[&_[data-chat-provider-model-picker]]:max-w-36 @max-[21rem]:[&_[data-chat-provider-model-picker]]:max-w-20 @max-[18rem]:[&_[data-chat-provider-model-picker]]:max-w-14">
                    <BotModelPicker
                      environmentId={environmentId}
                      projectId={bot.projectId}
                      value={bot.modelSelection}
                      disabled={locked}
                      open={modelPickerOpen}
                      onOpenChange={setModelPickerOpen}
                      onChange={(selection) => void onSetModel(selection)}
                    />
                  </span>
                ) : null}
                <ComposerPrimaryActions
                  compact
                  canOperateThread={!locked}
                  pendingAction={null}
                  isRunning={false}
                  canInterrupt={false}
                  isSendBusy={draft.sending}
                  sendDisabledReason={null}
                  isEnvironmentUnavailable={false}
                  isPreparingWorktree={false}
                  hasSendableContent={draft.text.trim().length > 0 || speech.blocksSubmission}
                  voiceInputActive={speech.blocksSubmission}
                  submitAriaLabel={
                    composerMode === "swarm"
                      ? gt`Start swarm`
                      : kind === "task"
                        ? gt`Send task`
                        : gt`Send message`
                  }
                >
                  <TextFieldSpeechControls speech={speech} disabled={locked} />
                </ComposerPrimaryActions>
              </ComposerSurface.Footer>
            </div>
          </div>
        </form>
      </ComposerSurface.Host>
    </ComposerSurface.Shell>
  );
}
