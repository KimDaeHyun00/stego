import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  type Bot,
  type BotLookAroundEvery,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@stego-dev/contracts";
import { isAtomCommandInterrupted } from "@stego-dev/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import {
  CalendarClockIcon,
  ChevronRightIcon,
  CircleStopIcon,
  ClockIcon,
  ExternalLinkIcon,
  ScanSearchIcon,
  TextCursorInputIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useComposerDraftStore } from "~/composerDraftStore";
import { botStandaloneScanShells, isBotShellActive } from "~/state/bots";
import { useQuietThreadProjection, useQuietThreadShells } from "~/state/entities";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { cn } from "~/lib/utils";
import { toastManager } from "~/components/ui/toast";
import type { ChatComposerHandle } from "../chat/ChatComposer";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { ComposerPendingUserInputPanel } from "../chat/ComposerPendingUserInputPanel";
import { ComposerPrimaryActions } from "../chat/ComposerPrimaryActions";
import {
  usePendingThreadRequests,
  usePendingUserInputDraft,
} from "../chat/usePendingThreadRequests";
import { SettingsGroup } from "../settings/SettingsGroup";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

const EVERY_ORDER: ReadonlyArray<BotLookAroundEvery> = [
  "every-4h",
  "every-2h",
  "twice-daily",
  "mornings",
];

function PendingScanRequests({
  threadRef,
  hasPendingApprovals,
  hasPendingUserInput,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
}) {
  const gt = useGT();
  const { environmentId, threadId } = threadRef;
  const structure = useQuietThreadProjection(threadRef);
  const projection = structure?.projection;
  const serverProjection = projection
    ? {
        ...projection,
        runtimeRequests: projection.runtimeRequests.filter(
          (request) => request.status === "pending" && request.responseCapability.type === "live",
        ),
      }
    : null;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const supportsQuestionAttachments = serverConfig != null;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const setComposerDraftPrompt = useComposerDraftStore((state) => state.setPrompt);
  const promptRef = useRef("");
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const requests = usePendingThreadRequests({
    environmentId,
    activeThreadId: threadId,
    serverProjection,
    supportsQuestionAttachments,
    composerDraftTarget: threadRef,
    setComposerDraftPrompt,
    promptRef,
    composerRef,
    setThreadError: (_id, error) => {
      if (error) toastManager.add({ type: "error", title: error });
    },
  });
  const { activePendingUserInput: pending, activePendingIsResponding: busy } = requests;
  const {
    activePendingDraftAnswers,
    activePendingQuestionIndex,
    activePendingProgress: progress,
    activePendingResolvedAnswers,
  } = usePendingUserInputDraft({
    environmentId,
    activeThreadId: threadId,
    activePendingUserInput: pending,
    supportsQuestionAttachments,
  });
  const question = progress?.activeQuestion;
  const hasVisibleCard =
    requests.pendingApprovals.length > 0 ||
    (pending !== null && question != null && progress != null);

  if (!hasVisibleCard && (hasPendingApprovals || hasPendingUserInput)) {
    return (
      <p className="text-xs text-muted-foreground">
        {hasPendingApprovals ? (
          <T>
            A command is waiting for your approval. Open the scan thread to review full details.
          </T>
        ) : (
          <T>The scan is waiting for your answer. Open the scan thread to respond.</T>
        )}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {requests.pendingApprovals.map((approval) => (
        <div
          key={approval.requestId}
          className="rounded-lg border border-warning/30 bg-warning-surface px-3 py-2"
        >
          <p className="text-xs font-medium text-warning-foreground">
            <T>Command approval requested</T>
          </p>
          {approval.detail === undefined ? null : (
            <p className="mt-1 text-sm whitespace-pre-wrap break-words text-foreground/90">
              {approval.detail}
            </p>
          )}
          {approval.reason === undefined ? null : (
            <p className="mt-1 text-xs break-words text-muted-foreground">{approval.reason}</p>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
            <ComposerPendingApprovalActions
              requestId={approval.requestId}
              isResponding={requests.respondingRequestIds.includes(approval.requestId)}
              canRespond={canOperate && approval.responseCapability === "live"}
              options={approval.options}
              onRespondToApproval={requests.onRespondToApproval}
            />
          </div>
        </div>
      ))}
      {pending && question && progress ? (
        <form
          className="flex min-w-0 flex-col gap-2 rounded-lg border border-border/70 bg-background/60 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (canOperate && !busy) requests.onAdvanceActivePendingUserInput();
          }}
        >
          <ComposerPendingUserInputPanel
            pendingUserInputs={requests.pendingUserInputs}
            cwd={undefined}
            threadRef={threadRef}
            disabled={
              !canOperate ||
              busy ||
              Boolean(progress.customAnswer.trim()) ||
              (activePendingDraftAnswers[question.id]?.attachmentCount ?? 0) > 0 ||
              Boolean(activePendingDraftAnswers[question.id]?.attachmentsBlocked)
            }
            respondingRequestIds={busy ? [pending.requestId] : []}
            answers={activePendingDraftAnswers}
            questionIndex={activePendingQuestionIndex}
            onToggleOption={requests.onSelectActivePendingUserInputOption}
            onAdvance={requests.onAdvanceActivePendingUserInputStable}
            onDismiss={requests.onDismissUserInput}
          />
          {question.allowCustomAnswer !== false ? (
            <Textarea
              rows={2}
              aria-label={gt`Type your answer`}
              placeholder={gt`Type your answer`}
              disabled={!canOperate || busy}
              value={progress.customAnswer}
              onChange={(event) =>
                requests.onChangeActivePendingUserInputCustomAnswer(question.id, event.target.value)
              }
            />
          ) : null}
          <ComposerPrimaryActions
            compact
            canOperateThread={canOperate}
            pendingAction={{
              questionIndex: activePendingQuestionIndex,
              isLastQuestion: progress.isLastQuestion,
              canAdvance: progress.canAdvance,
              isResponding: busy,
              isComplete: Boolean(activePendingResolvedAnswers),
            }}
            onPreviousPendingQuestion={requests.onPreviousActivePendingUserInputQuestion}
            isRunning={false}
            canInterrupt={false}
            isSendBusy={busy}
            sendDisabledReason={null}
            isEnvironmentUnavailable={false}
            isPreparingWorktree={false}
            hasSendableContent={progress.canAdvance}
          />
        </form>
      ) : null}
    </div>
  );
}

export function BotLookAroundScanCard({
  environmentId,
  shell,
}: {
  readonly environmentId: EnvironmentId;
  readonly shell: Pick<
    EnvironmentThreadShell,
    "id" | "title" | "latestRun" | "hasPendingApprovals" | "hasPendingUserInput"
  >;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [interrupting, setInterrupting] = useState(false);
  const active = isBotShellActive(shell);
  const waiting = active && (shell.hasPendingApprovals || shell.hasPendingUserInput);
  const status = shell.latestRun?.status;

  const cancelScan = async () => {
    if (interrupting || !active) return;
    setInterrupting(true);
    const result = await interruptTurn({
      environmentId,
      input: { threadId: shell.id },
    }).finally(() => {
      setInterrupting(false);
    });
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not cancel the scan.` });
    }
  };

  const openScanThread = () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: shell.id },
    });
  };

  return (
    <section
      data-look-around-scan-card=""
      className={cn(
        "rounded-xl border shadow-xs/5",
        shell.hasPendingApprovals && active
          ? "border-warning/40 bg-warning-surface/60"
          : "border-border/60 bg-card/40",
      )}
    >
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <ScanSearchIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate text-xs font-medium text-foreground">
            {shell.title || gt`Look around scan`}
          </span>
        </span>
        {shell.hasPendingApprovals && active ? (
          <Badge size="sm" variant="warning">
            <T>Waiting for command approval</T>
          </Badge>
        ) : shell.hasPendingUserInput && active ? (
          <Badge size="sm" variant="info">
            <T>Waiting for your answer</T>
          </Badge>
        ) : active ? (
          <Badge size="sm" variant="secondary">
            <Spinner size="sm" />
            <T>Scanning</T>
          </Badge>
        ) : status === "interrupted" || status === "cancelled" ? (
          <Badge size="sm" variant="secondary">
            <T>Cancelled</T>
          </Badge>
        ) : status === "failed" ? (
          <Badge size="sm" variant="error">
            <T>Failed</T>
          </Badge>
        ) : (
          <Badge size="sm" variant="success">
            <T>Completed</T>
          </Badge>
        )}
      </div>
      {waiting ? (
        <div className="border-t border-border/60 px-3 py-2.5">
          <PendingScanRequests
            threadRef={scopeThreadRef(environmentId, shell.id)}
            hasPendingApprovals={shell.hasPendingApprovals}
            hasPendingUserInput={shell.hasPendingUserInput}
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 px-3 py-2">
        <Button type="button" variant="outline" size="xs" onClick={openScanThread}>
          <ExternalLinkIcon aria-hidden className="size-3" />
          <T>Open scan thread</T>
        </Button>
        {active ? (
          <Button
            type="button"
            variant="destructive-outline"
            size="xs"
            disabled={interrupting}
            aria-busy={interrupting}
            onClick={() => void cancelScan()}
          >
            {interrupting ? (
              <Spinner size="sm" />
            ) : (
              <CircleStopIcon aria-hidden className="size-3" />
            )}
            <T>Cancel scan</T>
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export function useEveryLabels(): Record<BotLookAroundEvery, string> {
  const gt = useGT();
  return {
    "every-4h": gt`Every 4 hours, 8 AM to 8 PM`,
    "every-2h": gt`Every 2 hours, 8 AM to 8 PM`,
    "twice-daily": gt`Twice a day, 8 AM and 1 PM`,
    mornings: gt`Each morning at 8 AM`,
  };
}

/** The cadence as one short clause, for the settings row's trailing value. */
export function lookAroundCadenceLabel(
  lookAround: Bot["lookAround"],
  labels: Record<BotLookAroundEvery, string>,
): string | undefined {
  return lookAround.enabled ? labels[lookAround.every] : undefined;
}

/**
 * The bot's look-around page: whether it scans, when, and what for. Scans are read-only by
 * construction — plan mode is the enforcement — so the page can say so plainly.
 */
export function BotLookAroundPage({
  environmentId,
  bot,
  editable,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly editable: boolean;
}) {
  const gt = useGT();
  const everyLabels = useEveryLabels();
  const updateBot = useAtomCommand(serverEnvironment.updateBot, {
    label: "bot look-around update",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runBotLookAroundNow, {
    label: "bot look-around run now",
    reportFailure: false,
  });
  const botsLiveQuery = useEnvironmentQuery(
    serverEnvironment.botsLive({ environmentId, input: {} }),
  );
  const scanShells = botStandaloneScanShells(
    useQuietThreadShells(),
    botsLiveQuery.data?.tasks ?? [],
    environmentId,
    { botId: bot.id },
  );
  const latestScan = scanShells[0] ?? null;
  const hasActiveScan = latestScan !== null && isBotShellActive(latestScan);
  const [focusDraft, setFocusDraft] = useState(bot.lookAround.focus);
  const [scanStarting, setScanStarting] = useState(false);

  const save = async (patch: Partial<Bot["lookAround"]>) => {
    const result = await updateBot({
      environmentId,
      input: {
        id: bot.id,
        lookAround: {
          enabled: bot.lookAround.enabled,
          every: bot.lookAround.every,
          weekdaysOnly: bot.lookAround.weekdaysOnly,
          focus: bot.lookAround.focus,
          ...patch,
        },
      },
    });
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not change look-around settings.` });
    }
  };

  const commitFocus = async () => {
    const trimmed = focusDraft.trim();
    if (trimmed === bot.lookAround.focus) return;
    await save({ focus: trimmed });
  };

  const lookNow = async () => {
    if (scanStarting || hasActiveScan) return;
    setScanStarting(true);
    const result = await runNow({ environmentId, input: { botId: bot.id } }).finally(() => {
      setScanStarting(false);
    });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: result.value.started
          ? gt`The bot is looking around. Suggestions appear on your home.`
          : gt`A scan is already running.`,
      });
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not start the scan.` });
    }
  };

  const enabled = bot.lookAround.enabled;
  return (
    <div className="scrollbar-gutter-both flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-md flex-col gap-5 px-4 py-5">
        <header className="flex items-start gap-3">
          <span
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-xl border shadow-xs/5 transition-colors motion-reduce:transition-none",
              enabled
                ? "border-primary/25 bg-primary/8 text-primary"
                : "border-border/60 bg-card/50 text-muted-foreground",
            )}
          >
            <ScanSearchIcon aria-hidden className="size-4.5" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <h3 className="min-w-0 flex-1 pt-0.5 text-base leading-6 font-semibold break-words text-foreground">
                <T>Look around</T>
              </h3>
              <Switch
                aria-label={gt`Look around`}
                checked={enabled}
                disabled={!editable}
                onCheckedChange={(checked) => void save({ enabled: checked })}
                className="mt-1"
              />
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
              <T>
                The bot reads what it can a few times a day and lists next steps on your home. Scans
                only read: anything it would change becomes a suggestion, never a mutation.
              </T>
            </p>
          </div>
        </header>

        {latestScan !== null ? (
          <BotLookAroundScanCard environmentId={environmentId} shell={latestScan} />
        ) : null}

        {enabled ? (
          <SettingsGroup className="overflow-hidden">
            <Menu>
              <MenuTrigger
                render={
                  <button
                    type="button"
                    disabled={!editable}
                    aria-label={gt`How often`}
                    className="flex w-full cursor-pointer items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-64 disabled:hover:bg-transparent disabled:hover:text-inherit"
                  />
                }
              >
                <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                  <CalendarClockIcon aria-hidden className="size-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm leading-5 break-words text-foreground">
                    <T>How often</T>
                  </span>
                  <span className="mt-0.5 block text-xs leading-4 break-words text-muted-foreground">
                    {everyLabels[bot.lookAround.every]}
                  </span>
                </span>
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground/70"
                />
              </MenuTrigger>
              <MenuPopup className="w-72" align="end">
                <MenuRadioGroup
                  aria-label={gt`How often`}
                  value={bot.lookAround.every}
                  onValueChange={(every: BotLookAroundEvery) => {
                    if (every !== bot.lookAround.every) void save({ every });
                  }}
                >
                  {EVERY_ORDER.map((every) => (
                    <MenuRadioItem key={every} value={every} closeOnClick>
                      <span className="block text-wrap leading-5">{everyLabels[every]}</span>
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
              </MenuPopup>
            </Menu>

            <div className="flex items-center gap-3 px-3 py-2.5">
              <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                <ClockIcon aria-hidden className="size-4" />
              </span>
              <span className="min-w-0 flex-1 text-sm leading-5 break-words text-foreground">
                <T>Weekdays only</T>
              </span>
              <Switch
                aria-label={gt`Weekdays only`}
                checked={bot.lookAround.weekdaysOnly}
                disabled={!editable}
                onCheckedChange={(checked) => void save({ weekdaysOnly: checked })}
              />
            </div>

            <div className="flex items-start gap-3 px-3 py-3">
              <span className="mt-1 flex size-4 shrink-0 items-center justify-center text-muted-foreground">
                <TextCursorInputIcon aria-hidden className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="bot-look-around-focus"
                  className="block text-sm leading-5 break-words text-foreground"
                >
                  <T>What to look for</T>
                </label>
                <Input
                  id="bot-look-around-focus"
                  value={focusDraft}
                  disabled={!editable}
                  placeholder={gt`Anything waiting on you: failing checks, unfinished work, follow-ups you promised`}
                  onChange={(event) => setFocusDraft(event.currentTarget.value)}
                  onBlur={() => void commitFocus()}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                  className="mt-2"
                />
              </div>
            </div>
          </SettingsGroup>
        ) : null}

        <section className="rounded-xl border border-border/60 bg-card/40 shadow-xs/5">
          <div className="space-y-1.5 px-3 py-3">
            {bot.lookAround.lastRunAt !== null ? (
              <p className="text-xs leading-5 break-words text-muted-foreground">
                {gt`Last looked ${new Date(bot.lookAround.lastRunAt).toLocaleString()}`}
              </p>
            ) : (
              <p className="text-xs leading-5 break-words text-muted-foreground">
                <T>Has not looked yet</T>
              </p>
            )}
            {bot.lookAround.nextRunAt !== null ? (
              <p className="text-xs leading-5 break-words text-muted-foreground">
                {gt`Next look ${new Date(bot.lookAround.nextRunAt).toLocaleString()}`}
              </p>
            ) : null}
          </div>
          <div className="border-t border-border/60 px-3 py-3">
            <Button
              variant="default"
              size="sm-multiline"
              disabled={!editable || scanStarting || hasActiveScan}
              aria-busy={scanStarting}
              onClick={() => void lookNow()}
              className="w-full"
            >
              <ScanSearchIcon aria-hidden className="size-3.5" />
              {hasActiveScan ? <T>Scan in progress</T> : <T>Look now</T>}
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
