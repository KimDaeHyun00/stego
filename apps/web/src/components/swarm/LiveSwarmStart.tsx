import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  LIVE_SWARM_MAX_WORKING_DEFAULT,
  type Bot,
  type EnvironmentId,
  type LiveSwarm,
} from "@stego-dev/contracts";
import { T, msg, useGT, useMessages } from "gt-react";
import { ClipboardCheckIcon, PaperclipIcon, UsersRoundIcon } from "lucide-react";
import { lazy, Suspense, useRef, useState, type DragEvent, type FormEvent } from "react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import {
  botComposerParentKey,
  botSwarmFilesKey,
  clearSwarmDraft,
  patchBotDraft,
  patchSwarmDraft,
  useBotComposerDraft,
  useSwarmDraft,
} from "~/state/bots";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScopeDenied } from "~/state/session";
import { BotAttachmentPreviews } from "../bots/BotAttachments";
import { botToneStyle } from "../bots/BotMessage";
import { BotStarterRows, type BotStarter } from "../bots/BotStarterRows";
import { swarmModelLabel } from "../bots/botSwarmModels";
import { newSwarmIdempotencyKey } from "../bots/masterSwarm.logic";
import { useBotAttachments } from "../bots/useBotAttachments";
import { ComposerAttachButton, ComposerAttachInput } from "../chat/ComposerAttachmentStrip";
import { ComposerSurface } from "../chat/ComposerSurface";
import { Button } from "../ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { useStartLiveSwarm } from "./useStartLiveSwarm";

const SwarmDemo = lazy(() =>
  import("./SwarmDemo").then((module) => ({ default: module.SwarmDemo })),
);

const IDEAS: ReadonlyArray<BotStarter> = [
  {
    id: "feature",
    label: msg`Build a feature end to end`,
    prompt: msg`Build this feature end to end, with its server side, screens and tests: `,
  },
  {
    id: "research",
    label: msg`Look into a question from every side`,
    prompt: msg`Look into this question from several sides at once, check each other's findings and write one clear answer with sources: `,
  },
  {
    id: "review",
    label: msg`Go through a whole project and fix what is wrong`,
    prompt: msg`Go through this project part by part, list what is wrong, fix it and check each other's fixes: `,
  },
];

const AT_ONCE_CHOICES = [2, 4, LIVE_SWARM_MAX_WORKING_DEFAULT, 10, 16] as const;

/** Why no swarm can start, in the order a person would ask about them. */
type Block = "archived" | "permission" | "loading" | "no-models";

function BlockNote({ block }: { readonly block: Block }) {
  switch (block) {
    case "archived":
      return <T>This bot is archived. Unarchive it to hand the swarm work.</T>;
    case "permission":
      return <T>You do not have permission to run bots on this environment.</T>;
    case "no-models":
      return (
        <T>
          No models are connected, so the swarm cannot run yet. Connect or enable a provider in
          settings.
        </T>
      );
    case "loading":
      return null;
  }
}

/**
 * Where a live swarm starts: the goal in the owner's words, and nothing else they have to know. It
 * works on any engine and needs no repository.
 */
export function LiveSwarmStart({
  bot,
  environmentId,
  workspaceLabel,
  providersLoaded,
  noModelsConnected,
  onStarted,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly workspaceLabel: string;
  readonly providersLoaded: boolean;
  readonly noModelsConnected: boolean;
  readonly onStarted: (swarm: LiveSwarm) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const start = useStartLiveSwarm(environmentId);
  const canStart = useAtomValue(serverEnvironment.startLiveSwarm.permissionAtom(environmentId));
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const draftKey = botComposerParentKey(environmentId, bot.id);
  const filesKey = botSwarmFilesKey(environmentId, bot.id);
  const draft = useSwarmDraft(draftKey);
  const files = useBotComposerDraft(filesKey);
  const { request, sending } = draft;
  const {
    enabled: attachmentsEnabled,
    remove,
    stage,
  } = useBotAttachments({ environmentId, draftKey: filesKey, locked: sending });
  const [approvePlan, setApprovePlan] = useState(bot.planGate);
  const [maxWorking, setMaxWorking] = useState<number>(LIVE_SWARM_MAX_WORKING_DEFAULT);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const block: Block | null =
    bot.archivedAt !== null
      ? "archived"
      : readOnly
        ? "permission"
        : !canStart || !providersLoaded
          ? "loading"
          : noModelsConnected
            ? "no-models"
            : null;
  const goal = request.trim();
  const ready = goal !== "" && block === null && !sending && !files.preparing;
  const modelLabel = swarmModelLabel(
    bot.modelSelection,
    settings?.providerPools ?? {},
    settings?.providerFailoverChains ?? {},
  );
  const write = (text: string) =>
    patchSwarmDraft(draftKey, { request: text, idempotencyKey: null });
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    const clientRequestId = draft.idempotencyKey ?? newSwarmIdempotencyKey();
    patchSwarmDraft(draftKey, { idempotencyKey: clientRequestId, sending: true });
    const swarm = await start(
      { botId: bot.id, goal, clientRequestId, approvePlan, maxWorking },
      files.attachments,
    ).finally(() => patchSwarmDraft(draftKey, { sending: false }));
    if (swarm === null) return;
    clearSwarmDraft(draftKey);
    patchBotDraft(filesKey, { attachments: [] });
    onStarted(swarm);
  };
  const onDrop = (event: DragEvent<HTMLFormElement>) => {
    setDraggingFiles(false);
    if (event.dataTransfer.files.length === 0) return;
    event.preventDefault();
    void stage(Array.from(event.dataTransfer.files));
  };

  return (
    <div className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div
        style={botToneStyle(bot.avatarHue)}
        className="bot-tone m-auto flex w-full min-w-0 flex-col gap-5 pb-6"
      >
        <div inert className="h-84 w-full">
          <Suspense fallback={null}>
            <SwarmDemo hue={bot.avatarHue} name={bot.name} playing={!sending} />
          </Suspense>
        </div>
        <div className="relative mx-auto flex w-full max-w-2xl min-w-0 flex-col gap-6 px-4 sm:px-6">
          <div className="flex flex-col items-center gap-1.5 text-center">
            <h2 className="text-xl leading-7 font-medium tracking-tight text-balance text-foreground">
              <T>Give the whole team one goal</T>
            </h2>
            <p className="max-w-lg text-sm leading-6 text-pretty text-muted-foreground">
              {gt`${{ bot: bot.name }} picks the members and hands out the work. They talk to each other while they work, and you see and hear all of it.`}
            </p>
          </div>
          <form
            aria-label={gt`New swarm`}
            onSubmit={(event) => void submit(event)}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes("Files")) return;
              event.preventDefault();
              if (attachmentsEnabled && !sending) setDraggingFiles(true);
            }}
            onDragLeave={(event) => {
              const next = event.relatedTarget;
              if (!(next instanceof Node) || !event.currentTarget.contains(next))
                setDraggingFiles(false);
            }}
            onDrop={onDrop}
          >
            {attachmentsEnabled ? (
              <ComposerAttachInput
                ref={fileInputRef}
                onPickFiles={(picked) => void stage(picked)}
              />
            ) : null}
            <ComposerSurface.Shell>
              <ComposerSurface.Host>
                <ComposerSurface.Body className="px-1.5 pt-2 pb-1 text-base sm:text-sm">
                  {draggingFiles ? (
                    <div className="pointer-events-none absolute inset-1 z-20 flex items-center justify-center gap-2 rounded-xl border border-dashed border-primary bg-card/90 text-sm font-medium text-foreground transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none">
                      <PaperclipIcon aria-hidden className="size-4 text-primary" />
                      {gt`Drop to attach`}
                    </div>
                  ) : null}
                  {files.attachments.length === 0 ? null : (
                    <div className="px-2.5 pt-1">
                      <BotAttachmentPreviews
                        attachments={files.attachments}
                        locked={sending}
                        environmentId={environmentId}
                        removeAttachment={remove}
                      />
                    </div>
                  )}
                  <Textarea
                    ref={textRef}
                    unstyled
                    dir="auto"
                    value={request}
                    onChange={(event) => write(event.target.value)}
                    onPaste={(event) => {
                      const pasted = Array.from(event.clipboardData.files);
                      if (pasted.length === 0 || !attachmentsEnabled) return;
                      event.preventDefault();
                      void stage(pasted);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                      if (event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }}
                    rows={3}
                    readOnly={sending}
                    placeholder={gt`What should the team get done?`}
                    aria-label={gt`Goal of the swarm`}
                    className="flex w-full"
                  />
                </ComposerSurface.Body>
                <ComposerSurface.Footer className="flex-wrap gap-1.5 px-2.5 pb-2.5">
                  {attachmentsEnabled ? (
                    <ComposerAttachButton
                      onOpenPicker={() => {
                        if (!sending) fileInputRef.current?.click();
                      }}
                    />
                  ) : null}
                  <SharedTooltipTrigger
                    render={
                      <Button
                        size="sm-pill"
                        variant={approvePlan ? "secondary" : "ghost-muted"}
                        aria-pressed={approvePlan}
                        disabled={sending}
                        onClick={() => setApprovePlan(!approvePlan)}
                      />
                    }
                    label={
                      approvePlan
                        ? gt`The team waits until you have seen the plan and said yes.`
                        : gt`The team starts as soon as the plan is made.`
                    }
                  >
                    <ClipboardCheckIcon aria-hidden />
                    <T context="setting of a new swarm: the plan needs the owner's yes">
                      Check the plan first
                    </T>
                  </SharedTooltipTrigger>
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          size="sm-pill"
                          variant="ghost-muted"
                          disabled={sending}
                          aria-label={gt`How many work at the same time: ${{ count: maxWorking }}`}
                        />
                      }
                    >
                      <UsersRoundIcon aria-hidden />
                      {gt`${{ count: maxWorking }} at once`}
                    </MenuTrigger>
                    <MenuPopup align="start">
                      <MenuRadioGroup
                        value={String(maxWorking)}
                        onValueChange={(value) => setMaxWorking(Number(value))}
                      >
                        {AT_ONCE_CHOICES.map((count) => (
                          <MenuRadioItem key={count} value={String(count)}>
                            {gt`Up to ${{ count }} work at once`}
                          </MenuRadioItem>
                        ))}
                      </MenuRadioGroup>
                    </MenuPopup>
                  </Menu>
                  <span className="min-w-0 flex-1" />
                  <Button type="submit" size="sm-touch" disabled={!ready}>
                    {sending ? <Spinner size="xs" /> : null}
                    <T>Start swarm</T>
                  </Button>
                </ComposerSurface.Footer>
              </ComposerSurface.Host>
            </ComposerSurface.Shell>
            <p
              role={block === null || block === "loading" ? undefined : "note"}
              className={cn(
                "px-1 pt-2 text-xs leading-5",
                block === null || block === "loading"
                  ? "truncate text-muted-foreground"
                  : "text-warning-foreground",
              )}
            >
              {block === null || block === "loading" ? (
                [workspaceLabel, modelLabel].filter(Boolean).join(" · ")
              ) : (
                <BlockNote block={block} />
              )}
            </p>
          </form>
          {block !== null && block !== "loading" ? null : (
            <BotStarterRows
              starters={IDEAS}
              disabled={sending}
              onPick={(idea) => {
                // An idea opens the goal; what is already written stays behind it.
                const opening = IDEAS.map((other) => messages(other.prompt)).find((prompt) =>
                  request.startsWith(prompt),
                );
                const text = `${messages(idea.prompt)}${request.slice(opening?.length ?? 0)}`;
                write(text);
                requestAnimationFrame(() => {
                  textRef.current?.focus();
                  textRef.current?.setSelectionRange(text.length, text.length);
                });
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
