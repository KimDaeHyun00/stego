import { useAtomValue } from "@effect/atom-react";
import { formatComposerModelMention } from "@stego-dev/client-runtime/composer-model-mentions";
import type { ContextWindowSnapshot } from "@stego-dev/client-runtime/state/context-window";
import type {
  Bot,
  BotTask,
  EnvironmentId,
  ModelSelection,
  ParsedAutoCompactWindow,
  RuntimeMode,
} from "@stego-dev/contracts";
import { getProviderAttachmentLimitError } from "@stego-dev/contracts";
import { settlePromise } from "@stego-dev/client-runtime/state/runtime";
import {
  isClearComposerCommand,
  serializeComposerFileLink,
} from "@stego-dev/shared/composerTrigger";
import { inheritedModelSelection } from "@stego-dev/shared/projectSettings";
import { stopWord } from "@stego-dev/shared/stopWord";
import {
  isNativeBotCommand,
  opensWithProviderCommand,
  providerCommandNames,
  providerSlashCommands,
  renamedStegoCommand,
} from "@stego-dev/shared/stegoCommands";
import { USAGE_LIMITS_COMMAND } from "@stego-dev/shared/usageLimits";
import { T, useGT, useMessages } from "gt-react";
import { PaperclipIcon, XIcon } from "lucide-react";
import {
  use,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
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
import { useMeasuredWidth } from "~/hooks/useMeasuredWidth";
import { useSoftwareKeyboardOpen } from "~/hooks/useSoftwareKeyboardOpen";
import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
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
  type BotDraft,
} from "~/state/bots";
import { useComposerPathSearch } from "~/state/queries";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useDictationShortcut } from "~/speech/useDictationShortcut";
import { useEnvironmentSpeechInput } from "~/speech/useEnvironmentSpeechInput";
import { TextFieldSpeechControls } from "~/speech/useTextFieldSpeech";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../ComposerPromptEditorTiptap";
import { ComposerContextActionsContext } from "../composerContextActions";
import { EMPTY_COMPOSER_CONTEXT_RECORDS } from "../composerContextPresentation";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";
import { ComposerAddMenu } from "../chat/ComposerAddMenu";
import { ComposerBanner } from "../chat/ComposerBanner";
import {
  ComposerCommandMenu,
  composerSuggestionOptionId,
  type ComposerCommandItem,
} from "../chat/ComposerCommandMenu";
import { DeferredComposerCommandMenuLayer } from "../chat/ComposerCommandMenuLayer";
import { ComposerAttachInput } from "../chat/ComposerAttachmentStrip";
import { ComposerContextRing } from "../chat/ComposerContextRing";
import { matchComposerModelItems } from "../chat/composerModelMentions";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import { ComposerSurface, composerMainSurfaceClassName } from "../chat/ComposerSurface";
import { searchSlashCommandItems } from "../chat/composerSlashCommandSearch";
import { SuggestedReplyHint } from "../chat/SuggestedReplyHint";
import { suggestedReplyToAccept, useSuggestedReply } from "../chat/useSuggestedReply";
import {
  HARNESS_SLASH_COMMANDS,
  expandHarnessSlashCommand,
  isHarnessSlashCommand,
  parseSwarmSlashCommand,
} from "../chat/harnessSlashCommands";
import { useLocalFolders } from "../chat/useLocalFolders";
import { useProviderWorkspaceSnapshotRefresh } from "../chat/useProviderWorkspaceSnapshotRefresh";
import { IntentCheckChip } from "../intentCheck/IntentCheckMenu";
import { IntentQuestionCard } from "../intentCheck/SendCheckCard";
import { useIntentCheck } from "../intentCheck/useIntentCheck";
import { useSendCheck } from "../intentCheck/useSendCheck";
import { rulesForRequest } from "@stego-dev/shared/workRules";
import { NO_WORK_RULES, useWorkRules } from "../workRules/useWorkRules";
import { ruledModel } from "../workRules/workRules.logic";
import { BotAttachmentPreviews } from "./BotAttachments";
import { BotAvatar } from "./BotAvatar";
import { BotComposerModes, type BotComposerMode } from "./BotComposerModes";
import { settledReplyText } from "./BotConversation.logic";
import { reportBotActionFailure } from "./BotDetailHeader";
import { BotModelPicker } from "./BotModelPicker";
import { useBotModelOptions } from "./botModelOptions";
import { useBotAttachments } from "./useBotAttachments";
import type { BotMessageToSend } from "./useBotDelivery";
import { useBotProviders } from "./useBotProviders";
import { useBotRuntimeMode } from "./useBotRuntimeMode";

/** Stego has its own clear and model, a bot may not sign out, and it has no screen for the rest. */
/** Below this width the model takes the text's place in one row, so the controls go under it. */
const ONE_ROW_WITH_MODEL_PX = 640;

const NOT_OFFERED_TO_BOTS = new Set([
  "clear",
  "model",
  "logout",
  "feedback",
  USAGE_LIMITS_COMMAND.name,
]);

/** The bot composer: the thread composer's surface over the per-bot keyed ephemeral draft store. */
export function BotComposer({
  bot,
  draftOwner,
  defaultKind = "chat",
  opensWork = true,
  answeredTask = null,
  environmentId,
  cwd,
  disabled,
  canSetModel,
  onSetModel,
  onSend,
  onStartSwarm,
  contextWindow = null,
  effectiveAutoCompactLimit = null,
  canCompact = false,
  compacting = false,
  onCompact,
  canResetContext = false,
  resettingContext = false,
  onResetContext,
  runningTask,
  onStop,
  editorRef,
  replyTo = null,
  replyStale = false,
  onCancelReply,
}: {
  readonly bot: Bot;
  /** Whose draft this edits. The home keeps one of its own, so its words survive a new recipient. */
  readonly draftOwner?: string;
  readonly defaultKind?: "chat" | "task";
  /** Whether the bot has nothing before this message that could say what it means. */
  readonly opensWork?: boolean;
  /** The task whose answer waits for the owner, so that an empty box can offer a reply to it. */
  readonly answeredTask?: BotTask | null;
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly disabled: boolean;
  readonly canSetModel: boolean;
  readonly onSetModel: (value: ModelSelection | null) => Promise<void>;
  /** Takes the message as is; delivery and its failures belong to the conversation. */
  readonly onSend: (message: BotMessageToSend) => void;
  /** Resolves to true once the swarm has taken the goal and its files. */
  readonly onStartSwarm?:
    | ((goal: string, attachments: BotDraft["attachments"]) => Promise<boolean>)
    | undefined;
  readonly contextWindow?: ContextWindowSnapshot | null;
  readonly effectiveAutoCompactLimit?: ParsedAutoCompactWindow;
  readonly canCompact?: boolean;
  readonly compacting?: boolean;
  readonly onCompact?: (() => void) | undefined;
  readonly canResetContext?: boolean;
  readonly resettingContext?: boolean;
  readonly onResetContext?: (() => void) | undefined;
  /** The turn Stop ends. New messages wait behind it. */
  readonly runningTask: BotTask | null;
  readonly onStop: (task: BotTask) => void;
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
  const parentKey = botComposerParentKey(environmentId, draftOwner ?? bot.id);
  const [selectedKind, setKind] = useBotComposerKind(parentKey, defaultKind);
  const [swarmModeBotId, setSwarmModeBotId] = useState<string | null>(null);
  const isSwarmMode = replyTo === null && canStartSwarm && swarmModeBotId === bot.id;
  // An answer is always tracked work: kind switching does not exist while the question is open.
  const kind = replyTo !== null ? ("task" as const) : selectedKind;
  const composerMode: BotComposerMode = isSwarmMode ? "swarm" : kind;
  const draftKey =
    replyTo !== null
      ? botComposerReplyKey(environmentId, bot.id, replyTo.id)
      : botComposerDraftKey(environmentId, draftOwner ?? bot.id, kind);
  const draft = useBotComposerDraft(draftKey);
  const settings = useEnvironmentSettings(environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const isSoftwareKeyboardOpen = useSoftwareKeyboardOpen();
  const { resolvedTheme } = useTheme();
  const formRef = useRef<HTMLFormElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [surfaceRef, surfaceWidth] = useMeasuredWidth();
  const [composerMenuAnchor, setComposerMenuAnchor] = useState<HTMLDivElement | null>(null);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);

  const cursor = draft.cursor;

  const [trigger, setTrigger] = useState<ComposerTrigger | null>(null);
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const locked = disabled || draft.sending || replyStale;
  const {
    enabled: attachmentsEnabled,
    stage: stageFiles,
    remove: removeAttachment,
  } = useBotAttachments({ environmentId, draftKey, locked });
  const localFolders = useLocalFolders(environmentId);
  const permissionMode = useBotRuntimeMode(environmentId, bot);
  const canUpdateBot =
    useAtomValue(serverEnvironment.updateBot.permissionAtom(environmentId)) &&
    bot.archivedAt === null;
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot permission mode",
    reportFailure: false,
  });
  const [savingRuntimeMode, setSavingRuntimeMode] = useState(false);
  const pickedIntentCheck = useIntentCheck(environmentId, bot.id);
  // A swarm plans its goal by itself and has nobody to ask.
  const intentCheck = isSwarmMode ? null : pickedIntentCheck;
  const sendCheck = useSendCheck({ targetKey: draftKey, text: draft.text, intentCheck });

  const { entries: providerEntries } = useBotProviders(environmentId, bot.projectId);
  const providers = providerEntries.map((entry) => entry.snapshot);
  const { data: workRules } = useWorkRules(environmentId);
  const workRulesPlace = { surface: "bot", projectId: bot.projectId } as const;
  const providerId = (
    bot.modelSelection ??
    ruledModel(
      rulesForRequest(workRules?.rules ?? NO_WORK_RULES, draft.text),
      workRulesPlace,
      providers,
    ) ??
    inheritedModelSelection(settings, bot.projectId)
  )?.instanceId;
  const provider = providerEntries.find((entry) => entry.instanceId === providerId);
  const { refresh: refreshProviderCommands } = useProviderWorkspaceSnapshotRefresh({
    environmentId,
    gitCwd: cwd,
    instanceId: provider?.instanceId,
  });

  const pathTriggerActive = trigger?.kind === "path";
  const workspaceEntries = useComposerPathSearch(
    {
      environmentId,
      cwd: pathTriggerActive ? cwd : null,
      query: pathTriggerActive ? trigger.query : null,
    },
    messages,
  );
  const { instanceEntries, modelOptionsByInstance } = useBotModelOptions(
    environmentId,
    bot.projectId,
    bot.modelSelection,
  );
  const contextActions = use(ComposerContextActionsContext);

  const menuItems: ComposerCommandItem[] = (() => {
    if (!trigger) return [];
    if (trigger.kind === "path") {
      return [
        ...matchComposerModelItems({
          instanceEntries,
          modelOptionsByInstance,
          query: trigger.query,
        }),
        ...workspaceEntries.entries.map((entry) => ({
          id: `path:${entry.kind}:${entry.path}`,
          type: "path" as const,
          path: entry.path,
          pathKind: entry.kind,
          searchTarget: workspaceEntries.searchedTarget,
          label: basenameOfPath(entry.path).normalize("NFC"),
          description: entry.path
            .slice(0, Math.max(0, entry.path.lastIndexOf("/")))
            .normalize("NFC"),
        })),
      ];
    }
    if (trigger.kind === "slash-command") {
      const opensMessage = replyTo === null && trigger.rangeStart === 0;
      return searchSlashCommandItems(
        [
          ...(opensMessage && canStartSwarm
            ? [
                {
                  id: "slash:swarm",
                  type: "slash-command" as const,
                  command: "swarm" as const,
                  label: "/stgswarm",
                  description: gt`Start a parallel multi-agent swarm from this message`,
                },
              ]
            : []),
          ...(opensMessage
            ? HARNESS_SLASH_COMMANDS.map((entry) => ({
                id: `slash:${entry.command}`,
                type: "slash-command" as const,
                command: entry.command,
                label: entry.slashLabel,
                description: messages(entry.description),
              }))
            : []),
          ...(canSetModel
            ? [
                {
                  id: "slash:model",
                  type: "slash-command" as const,
                  command: "model" as const,
                  label: "/stgmodel",
                  description: gt`Choose the model this bot uses`,
                },
              ]
            : []),
          ...(onResetContext !== undefined && canResetContext
            ? [
                {
                  id: "slash:clear",
                  type: "slash-command" as const,
                  command: "clear" as const,
                  label: "/stgclear",
                  description: gt`Start a fresh thread with a clean context`,
                },
              ]
            : []),
          ...(replyTo === null
            ? [
                {
                  id: "slash:task",
                  type: "slash-command" as const,
                  command: "task" as const,
                  label: "/stgtask",
                  description: gt`Switch to a tracked task`,
                },
                {
                  id: "slash:chat",
                  type: "slash-command" as const,
                  command: "chat" as const,
                  label: "/stgchat",
                  description: gt`Switch to a plain message`,
                },
              ]
            : []),
          ...(opensMessage && provider !== undefined
            ? providerSlashCommands(providers, provider.instanceId, cwd)
                .filter(({ name }) =>
                  name === "compact"
                    ? onCompact !== undefined && canCompact
                    : !NOT_OFFERED_TO_BOTS.has(name),
                )
                .map((command) => ({
                  id: `provider-slash-command:${command.name}`,
                  type: "provider-slash-command" as const,
                  provider: provider.driverKind,
                  command,
                  label: `/${command.name}`,
                  description:
                    command.name === "compact"
                      ? gt`Compact this bot's current conversation context`
                      : (command.description ?? command.input?.hint ?? gt`Run provider command`),
                }))
            : []),
        ],
        trigger.query,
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

  /** Adds to the end of a draft as typing would, so a "/" also opens the command list. */
  const typeAtEnd = useStableCallback((key: string, typed: string) => {
    const { text } = getBotDraft(key);
    const nextText = `${text}${text === "" || /\s$/.test(text) ? "" : " "}${typed}`;
    patchBotDraft(key, {
      text: nextText,
      cursor: collapseExpandedComposerCursor(nextText, nextText.length),
    });
    // A picked folder can arrive after the user has moved on to another draft.
    if (key !== draftKey) return;
    setTrigger(detectComposerTrigger(nextText, nextText.length));
    requestAnimationFrame(() => editorRef.current?.focusAtEnd());
  });

  const addFolder = async () => {
    const key = draftKey;
    const picked = await localFolders.pick(cwd);
    if (picked === null) return;
    const path = await localFolders.resolveBackendPath(picked.path, picked.target);
    if (path === null) {
      toastManager.add({
        type: "error",
        title: gt`Couldn't get the path of "${{ name: picked.path }}"`,
        description: gt`Type the folder path with @ instead.`,
      });
      return;
    }
    typeAtEnd(key, `${serializeComposerFileLink(path)} `);
  };

  const setRuntimeMode = async (runtimeMode: RuntimeMode) => {
    // A turn runs in the mode the server holds when it starts, so sending waits for the save.
    setSavingRuntimeMode(true);
    const result = await updateBot({
      environmentId,
      input: { id: bot.id, runtimeMode },
    }).finally(() => setSavingRuntimeMode(false));
    reportBotActionFailure(result, gt`Could not change the permission mode.`);
  };

  const switchMode = (next: BotComposerMode) => {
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
    if (item.type === "model") {
      if (latestTrigger?.kind !== "path") return;
      const replacement = `${formatComposerModelMention(item.instanceId, item.model)} `;
      const replacementRangeEnd = extendReplacementRangeForTrailingSpace(
        latestText,
        latestTrigger.rangeEnd,
        replacement,
      );
      applyReplacement(latestTrigger.rangeStart, replacementRangeEnd, replacement);
      requestAnimationFrame(() => editorRef.current?.focusAtEnd());
      return;
    }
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
    if (item.type === "slash-command" || item.type === "provider-slash-command") {
      if (latestTrigger?.kind !== "slash-command") return;
      const takesText =
        item.type === "slash-command"
          ? item.command === "swarm" || isHarnessSlashCommand(item.command)
          : item.command.name !== "compact";
      if (takesText) {
        const replacement = `${item.label} `;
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
      if (item.type === "provider-slash-command") {
        onCompact?.();
      } else if (item.command === "model") {
        setModelPickerOpen(true);
      } else if (item.command === "clear") {
        onResetContext?.();
      } else if (item.command === "task" || item.command === "chat") {
        switchMode(item.command);
      }
      requestAnimationFrame(() => editorRef.current?.focusAtEnd());
    }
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

  // Bots other than the leader keep talk and work apart, so only one side knows the answer. What
  // they ask about work is settled by a reply, never by more work.
  const repliesToAnswer =
    answeredTask !== null &&
    (replyTo !== null
      ? replyTo.id === answeredTask.id
      : bot.role === "chief" ||
        (kind === answeredTask.kind &&
          (kind === "chat" || answeredTask.outcome !== "needs_input")));
  const showsSuggestedReply =
    repliesToAnswer &&
    draft.text === "" &&
    draft.attachments.length === 0 &&
    !draft.preparing &&
    !locked &&
    !isSwarmMode &&
    !speech.freezesEditor &&
    runningTask === null;
  const { suggestion: suggestedReply, dismiss: dismissSuggestedReply } = useSuggestedReply(
    environmentId,
    showsSuggestedReply ? { botId: bot.id, taskId: answeredTask.id } : null,
  );
  /** Fills the offered reply in, where the owner can still change it before it is sent. */
  const acceptSuggestedReply = (): boolean => {
    const accepted = suggestedReplyToAccept(suggestedReply, getBotDraft(draftKey).text);
    if (accepted === null) return false;
    applyReplacement(0, 0, accepted);
    requestAnimationFrame(() => editorRef.current?.focusAtEnd());
    return true;
  };

  const performSend = useStableCallback(async (textOverride?: string) => {
    const key = draftKey;
    const snapshot = getBotDraft(key);
    const draftText = textOverride ?? snapshot.text;
    const rawPrompt = draftText.trim();
    if (
      rawPrompt.length === 0 ||
      locked ||
      savingRuntimeMode ||
      snapshot.sending ||
      snapshot.preparing
    ) {
      return;
    }
    if (replyTo === null && /^\/compact$/i.test(rawPrompt)) {
      if (onCompact !== undefined && canCompact && !compacting) {
        patchBotDraft(key, { text: "", cursor: 0 });
        setTrigger(null);
        onCompact();
      } else {
        toastManager.add({
          type: "warning",
          title: gt`Context compaction is not available right now.`,
        });
      }
      return;
    }
    if (replyTo === null && isClearComposerCommand(rawPrompt)) {
      if (onResetContext !== undefined && canResetContext && !resettingContext) {
        patchBotDraft(key, { text: "", cursor: 0 });
        setTrigger(null);
        onResetContext();
      } else {
        toastManager.add({
          type: "warning",
          title: gt`Cannot start a fresh thread right now.`,
        });
      }
      return;
    }
    const commandNames = providerCommandNames(providers, provider?.instanceId, cwd);
    const renamed =
      replyTo !== null
        ? null
        : renamedStegoCommand(
            rawPrompt,
            [
              ...(canStartSwarm ? ["swarm"] : []),
              ...HARNESS_SLASH_COMMANDS.map(({ command }) => command),
              "task",
              "chat",
            ],
            commandNames,
          );
    if (renamed !== null) {
      patchBotDraft(key, {
        text: renamed.text,
        cursor: collapseExpandedComposerCursor(renamed.text, renamed.text.length),
      });
      setTrigger(null);
      toastManager.add({
        type: "info",
        title: gt`${{ old: `/${renamed.name}` }} is now ${{ next: `/stg${renamed.name}` }}. Send again to run it.`,
      });
      return;
    }
    const asked = replyTo === null ? /^\/stg(task|chat)(?!\S)\s*/i.exec(rawPrompt) : null;
    const text = rawPrompt.slice(asked?.[0].length ?? 0);
    const sentKind =
      // The server ends the work at hand for it, and the bot says what has stopped.
      replyTo === null && stopWord(text) !== undefined
        ? "chat"
        : asked === null
          ? kind
          : asked[1]?.toLowerCase() === "task"
            ? "task"
            : "chat";
    if (text === "") {
      patchBotDraft(key, { text: "", cursor: 0 });
      switchMode(sentKind);
      return;
    }
    const prompt = replyTo === null ? expandHarnessSlashCommand(text) : text;
    if (replyTo === null && canStartSwarm) {
      const swarmSlash = parseSwarmSlashCommand(rawPrompt);
      const isGoal =
        isSwarmMode &&
        asked === null &&
        prompt === text &&
        !opensWithProviderCommand(text, commandNames);
      if (swarmSlash !== null || isGoal) {
        const goal = (swarmSlash !== null ? swarmSlash.goal : rawPrompt).trim();
        if (goal.length === 0) {
          toastManager.add({
            type: "warning",
            title: gt`Add a goal after /stgswarm to start a swarm.`,
          });
          return;
        }
        patchBotDraft(key, { sending: true });
        const settled = await settlePromise(() => onStartSwarm(goal, snapshot.attachments));
        patchBotDraft(key, { sending: false });
        if (settled._tag !== "Success" || !settled.value) return;
        const current = getBotDraft(key);
        if (current.text.trim() === rawPrompt && current.attachments === snapshot.attachments) {
          patchBotDraft(key, { text: "", cursor: 0, attachments: [] });
          setTrigger(null);
        }
        setSwarmModeBotId(null);
        return;
      }
    }
    const limitError = getProviderAttachmentLimitError(snapshot.attachments);
    if (limitError) {
      toastManager.add({ type: "error", title: limitError });
      return;
    }
    // Talking it over settles things by itself, and a file may say what the words leave open.
    const check =
      sentKind === "task" && replyTo === null && snapshot.attachments.length === 0
        ? sendCheck.find(draftText, { modelSettled: true, opensWork })
        : null;
    if (check !== null) {
      setTrigger(null);
      sendCheck.hold({ check, text: draftText });
      return;
    }
    const sentIntentCheck = sendCheck.readIntentCheck(draftText);
    onSend({
      text,
      prompt,
      // A planned task must come back with a plan, which a provider's command never writes.
      kind:
        bot.planGate &&
        replyTo === null &&
        isNativeBotCommand(
          { text, attachments: snapshot.attachments },
          providers,
          provider?.instanceId,
          cwd,
        )
          ? "chat"
          : sentKind,
      attachments: snapshot.attachments,
      replyToTaskId: replyTo?.id ?? null,
      ...(sentIntentCheck ? { intentCheck: sentIntentCheck } : {}),
    });
    // The message now lives in the conversation, files included; the composer is free at once.
    patchBotDraft(key, { text: "", cursor: 0, attachments: [] });
    setTrigger(null);
    if (asked !== null) switchMode(sentKind);
    if (replyTo !== null) onCancelReply?.();
  });

  const sendHeld = (answer?: string) => {
    if (sendCheck.held === null) return;
    const { text: asked } = sendCheck.held;
    const text = answer === undefined ? asked : `${asked}\n\n${answer}`;
    patchBotDraft(draftKey, { text, cursor: collapseExpandedComposerCursor(text, text.length) });
    sendCheck.settle(text);
    sendCheck.release();
    void performSend();
  };
  const leaveHeldSend = () => {
    sendCheck.release();
    editorRef.current?.focusAtEnd();
  };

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
      refreshProviderCommands();
      if (textChanged) patchBotDraft(draftKey, { text: nextValue, cursor: nextCursor });
      else patchBotDraft(draftKey, { cursor: nextCursor });
      setTrigger(detectComposerTrigger(nextValue, expandedCursor));
    },
  );

  const onCommandKeyDown = useStableCallback((key: string, event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return false;
    const menuIsActive = menuOpen && menuItems.length > 0;
    if (key === "Escape") {
      if (!menuOpen) {
        if (sendCheck.held !== null) sendCheck.release();
        else if (suggestedReply !== null) dismissSuggestedReply();
        else return false;
        return true;
      }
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
    if (
      (key === "Tab" || key === "ArrowRight") &&
      !menuOpen &&
      !event.shiftKey &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      acceptSuggestedReply()
    ) {
      return true;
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
    setDraggingFiles(false);
    // Dropping a file anywhere near the composer must never navigate the browser away.
    if (event.dataTransfer?.files.length) {
      event.preventDefault();
      if (attachmentsEnabled && !locked) void stageFiles(Array.from(event.dataTransfer.files));
    }
  });

  const running = runningTask !== null && !isSwarmMode;
  const hasSendableContent = draft.text.trim().length > 0 || speech.blocksSubmission;
  // A turn that only just began has no run to stop yet; its Stop shows at once and waits for it.
  const stopPending = running && runningTask.status !== "queued" && runningTask.threadId === null;
  const question = replyTo === null ? "" : settledReplyText(replyTo) || replyTo.prompt;
  const placeholder =
    composerMode === "swarm"
      ? gt`Describe a goal to run as a parallel swarm…`
      : replyTo !== null
        ? gt`Your answer to ${{ bot: bot.name }}`
        : running
          ? gt`Next message for ${{ bot: bot.name }}`
          : kind === "task"
            ? draftOwner === "home"
              ? // The heading above has asked already.
                gt`Describe the work, or paste a link or a file`
              : gt`What should ${{ bot: bot.name }} do?`
            : gt`Message ${{ bot: bot.name }} · / for commands`;

  return (
    <ComposerSurface.Shell>
      <ComposerSurface.Host>
        {attachmentsEnabled ? (
          <ComposerAttachInput ref={fileInputRef} onPickFiles={(files) => void stageFiles(files)} />
        ) : null}
        {sendCheck.held?.check.type === "intent" ? (
          <ComposerBanner.Attachment>
            <ComposerBanner.Root variant="info">
              <IntentQuestionCard
                key={sendCheck.held.id}
                gap={sendCheck.held.check.gap}
                onAnswer={sendHeld}
                onSendAsWritten={() => sendHeld()}
                onCancel={leaveHeldSend}
              />
            </ComposerBanner.Root>
          </ComposerBanner.Attachment>
        ) : null}
        <form
          ref={formRef}
          data-chat-composer-form="true"
          className={cn(composerMainSurfaceClassName(), "@container")}
          onDragOver={(event) => {
            if (!event.dataTransfer?.types.includes("Files")) return;
            event.preventDefault();
            if (attachmentsEnabled && !locked) setDraggingFiles(true);
          }}
          onDragLeave={(event) => {
            const next = event.relatedTarget;
            if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
              setDraggingFiles(false);
            }
          }}
          onDrop={onDrop}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <div data-chat-composer-main-surface="true">
            <div
              ref={surfaceRef}
              data-chat-composer-surface="true"
              className="rounded-2xl"
              data-inline-prompt={
                ((!canSetModel || (surfaceWidth ?? 0) >= ONE_ROW_WITH_MODEL_PX) &&
                  replyTo === null &&
                  sendCheck.held === null &&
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
                      "mb-2.5 flex items-center gap-2.5 rounded-xl py-1.5 pr-1.5 pl-2.5 transition-[opacity,translate] duration-300 ease-drawer starting:translate-y-1.5 starting:opacity-0 motion-reduce:transition-none",
                      replyStale ? "bg-warning-surface" : "bg-foreground/5",
                    )}
                  >
                    <BotAvatar hue={bot.avatarHue} still className="size-6" />
                    <span className="min-w-0 flex-1 text-xs leading-4">
                      <span
                        className={cn(
                          "block font-medium",
                          replyStale ? "text-warning-foreground" : "text-foreground",
                        )}
                      >
                        {replyStale
                          ? gt`Answered elsewhere. Cancel to write a normal message.`
                          : gt`Answering ${{ bot: bot.name }}`}
                      </span>
                      <span className="block truncate text-muted-foreground">{question}</span>
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={gt`Cancel reply`}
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
                    providerName={provider?.displayName}
                    activeItemId={activeItem?.id ?? null}
                    onHighlightedItemChange={setHighlightedItemId}
                    onSelect={onSelectItem}
                  />
                </DeferredComposerCommandMenuLayer>

                {draggingFiles ? (
                  <div className="pointer-events-none absolute inset-1 z-20 flex items-center justify-center gap-2 rounded-xl border border-dashed border-primary bg-card/90 text-sm font-medium text-foreground transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none">
                    <PaperclipIcon aria-hidden className="size-4 text-primary" />
                    {gt`Drop to attach`}
                  </div>
                ) : null}

                <BotAttachmentPreviews
                  attachments={draft.attachments}
                  locked={locked}
                  environmentId={environmentId}
                  removeAttachment={removeAttachment}
                />

                {/* The editor draws a picked model as a chip only where it knows the models. */}
                <ComposerContextActionsContext
                  value={{ ...contextActions, environmentId, cwd: cwd ?? undefined }}
                >
                  <ComposerPromptEditorTiptap
                    draftKey={draftKey}
                    editorRef={editorRef}
                    value={draft.text}
                    cursor={cursor}
                    richTextEnabled={settings.composerRichTextEnabled}
                    contextRecords={EMPTY_COMPOSER_CONTEXT_RECORDS}
                    skills={[]}
                    disabled={locked || speech.freezesEditor}
                    placeholder={suggestedReply ?? placeholder}
                    placeholderSuffix={
                      suggestedReply === null ? undefined : (
                        <SuggestedReplyHint
                          focusEditor={() => editorRef.current?.focusAtEnd()}
                          onAccept={acceptSuggestedReply}
                        />
                      )
                    }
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
                </ComposerContextActionsContext>
              </ComposerSurface.Body>
              <ComposerSurface.Footer className="gap-1 px-2 @max-[16rem]:flex-wrap max-sm:[&_button[type=submit]]:min-h-11 max-sm:[&_button[type=submit]]:min-w-11 pointer-coarse:[&_button[type=submit]]:min-h-11 pointer-coarse:[&_button[type=submit]]:min-w-11 sm:px-3">
                <div data-composer-attach="">
                  <ComposerAddMenu
                    environmentId={environmentId}
                    disabled={locked}
                    onAttachFiles={
                      attachmentsEnabled ? () => fileInputRef.current?.click() : undefined
                    }
                    onAddFolder={localFolders.canPick ? () => void addFolder() : undefined}
                    onSlashCommands={replyTo === null ? () => typeAtEnd(draftKey, "/") : undefined}
                    permissions={
                      canUpdateBot
                        ? {
                            ...permissionMode,
                            onChange: (mode) => void setRuntimeMode(mode),
                            note: (
                              <T>
                                The permission mode covers conversations and assigned work, from the
                                next message on.
                              </T>
                            ),
                          }
                        : undefined
                    }
                    focusEditor={() => editorRef.current?.focusAtEnd()}
                    intentCheck={intentCheck}
                    workRulesPlace={workRulesPlace}
                  />
                </div>
                {replyTo === null ? (
                  <BotComposerModes
                    mode={composerMode}
                    swarmAvailable={canStartSwarm}
                    disabled={locked}
                    onChange={switchMode}
                  />
                ) : null}
                {intentCheck?.picked ? (
                  <IntentCheckChip
                    check={intentCheck}
                    disabled={locked}
                    focusEditor={() => editorRef.current?.focusAtEnd()}
                  />
                ) : null}
                <span data-composer-spacer="" className="min-w-0 flex-1" />
                <ComposerContextRing
                  usage={contextWindow}
                  effectiveAutoCompactLimit={effectiveAutoCompactLimit}
                  canCompact={canCompact}
                  compacting={compacting}
                  onCompact={onCompact}
                  canResetContext={canResetContext}
                  resettingContext={resettingContext}
                  onResetContext={onResetContext}
                />
                {canSetModel ? (
                  <span
                    className={cn(
                      "flex min-w-0 shrink items-center @max-[30rem]:[&_[data-composer-control-label]]:hidden in-data-[inline-prompt]:@max-[45rem]:[&_[data-composer-control-label]]:hidden @max-[26rem]:[&_[data-chat-provider-model-picker]]:max-w-36",
                      // Beside the mode's icon there is no room for a name, so the model keeps its icon.
                      intentCheck?.picked
                        ? "@max-[24rem]:[&_[data-chat-provider-model-picker-label]]:hidden"
                        : "@max-[21rem]:[&_[data-chat-provider-model-picker-icon]]:hidden",
                    )}
                  >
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
                  canOperateThread={
                    !locked && !savingRuntimeMode && (hasSendableContent || !stopPending)
                  }
                  pendingAction={null}
                  isRunning={running}
                  canInterrupt={running}
                  runId={runningTask?.id ?? null}
                  followUpBehavior="queue"
                  canSteer={false}
                  onInterrupt={() => {
                    if (runningTask !== null) onStop(runningTask);
                  }}
                  isSendBusy={draft.sending}
                  sendDisabledReason={draft.preparing ? gt`Preparing the attachment…` : null}
                  isEnvironmentUnavailable={false}
                  isPreparingWorktree={false}
                  hasSendableContent={hasSendableContent}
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
