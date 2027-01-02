import { scopeThreadRef } from "@stego-dev/client-runtime/environment";
import { isAtomCommandInterrupted } from "@stego-dev/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@stego-dev/client-runtime/state/shell";
import type { EnvironmentId } from "@stego-dev/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { SquareIcon } from "lucide-react";
import { useState } from "react";

import { useDeadlinePassed } from "~/hooks/useDeadline";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { cn } from "~/lib/utils";
import { isBotShellActive } from "~/state/bots";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { STOPPING_MAX_MS } from "./BotConversation.logic";
import { BotLiveText } from "./BotLiveText";
import { BotRequestCards } from "./BotRequestCards";

/** One look around: how it is going, what it waits for, and the way into its full log. */
export function BotLookAroundScanCard({
  environmentId,
  botName,
  shell,
}: {
  readonly environmentId: EnvironmentId;
  readonly botName: string;
  readonly shell: Pick<
    EnvironmentThreadShell,
    "id" | "latestRun" | "hasPendingApprovals" | "hasPendingUserInput"
  >;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const wentOn = useDeadlinePassed(stoppedAt === null ? null : stoppedAt + STOPPING_MAX_MS);
  const active = isBotShellActive(shell);
  const stopping = active && stoppedAt !== null && !wentOn;
  const waiting = active && (shell.hasPendingApprovals || shell.hasPendingUserInput);
  const runStatus = shell.latestRun?.status;
  const status: { readonly mark: DotMatrixMark; readonly label: string } = stopping
    ? { mark: "stopped", label: gt`Stopping…` }
    : waiting && shell.hasPendingApprovals
      ? { mark: "approve", label: gt`Command needs approval` }
      : waiting
        ? { mark: "answer", label: gt`Answer needed` }
        : active
          ? { mark: "scanning", label: gt`Scanning` }
          : runStatus === "interrupted" || runStatus === "cancelled"
            ? { mark: "cancelled", label: gt`Cancelled` }
            : runStatus === "failed"
              ? { mark: "failed", label: gt`Failed` }
              : { mark: "done", label: gt`Completed` };

  const cancelScan = async () => {
    if (stopping || !active) return;
    setStoppedAt(Date.now());
    const result = await interruptTurn({ environmentId, input: { threadId: shell.id } });
    if (result._tag === "Success") return;
    setStoppedAt(null);
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add({ type: "error", title: gt`Could not cancel the scan.` });
    }
  };

  return (
    <section
      data-look-around-scan-card=""
      className="flex min-w-0 flex-col gap-2.5 glass-panel rounded-xl px-3 py-2.5 transition-[opacity,translate] duration-450 ease-spring starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <DotMatrix
          mark={status.mark}
          className={status.mark === "done" ? "text-muted-foreground" : undefined}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm leading-5 text-foreground">{gt`Look around scan`}</span>
          <span
            ref={status.mark === "scanning" ? observeVisibleAnimation : undefined}
            key={status.label}
            role="status"
            className={cn(
              "truncate text-xs leading-4.5 motion-safe:animate-label-in",
              status.mark === "approve"
                ? "text-warning-foreground"
                : status.mark === "answer"
                  ? "text-info-foreground"
                  : status.mark === "failed"
                    ? "text-error-foreground"
                    : "text-muted-foreground",
            )}
          >
            {status.mark === "scanning" ? (
              <BotLiveText className="truncate">{status.label}</BotLiveText>
            ) : (
              status.label
            )}
          </span>
        </span>
        <Button
          type="button"
          variant="ghost-muted"
          size="xs"
          onClick={() =>
            void navigate({
              to: "/$environmentId/$threadId",
              params: buildThreadRouteParams(scopeThreadRef(environmentId, shell.id)),
            })
          }
        >
          <T>Open scan thread</T>
        </Button>
        {active ? (
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label={gt`Cancel scan`}
            disabled={stopping}
            aria-busy={stopping}
            onClick={() => void cancelScan()}
          >
            {stopping ? <Spinner size="sm" /> : <SquareIcon aria-hidden />}
          </Button>
        ) : null}
      </div>
      {waiting ? (
        <BotRequestCards
          threadRef={scopeThreadRef(environmentId, shell.id)}
          botName={botName}
          taskId={null}
          framed={false}
          fallback={
            <p className="text-xs leading-5 text-muted-foreground">
              {shell.hasPendingApprovals ? (
                <T>
                  A command is waiting for your approval. Open the scan thread to review full
                  details.
                </T>
              ) : (
                <T>The scan is waiting for your answer. Open the scan thread to respond.</T>
              )}
            </p>
          }
        />
      ) : null}
    </section>
  );
}
