import type { ModelSelection } from "@stego-dev/contracts";
import { T, Var, msg, part, plural, useGT, useMessages } from "gt-react";
import { ArrowRightIcon, MessageSquareIcon } from "lucide-react";

import { DotMatrix } from "../DotMatrix";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { useAccountName } from "./ProviderAccountRow";
import type {
  AccountSwitchThreadImpact,
  ProviderAccountCardModel,
} from "./ProviderAccountsPanel.logic";

export interface PendingAccountSwitch {
  readonly from: ProviderAccountCardModel | null;
  readonly to: ProviderAccountCardModel;
  readonly nextModelSelection: ModelSelection;
  readonly impact: AccountSwitchThreadImpact;
}

const SHOWN_CHATS = 4;

/** Asks what happens to open chats before the account changes. */
export function ProviderAccountSwitchDialog({
  pending,
  driverName,
  busy,
  onCancel,
  onConfirm,
}: {
  readonly pending: PendingAccountSwitch;
  readonly driverName: string;
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (mode: "restart-idle" | "keep-running") => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const accountName = useAccountName();
  const { from, to, impact } = pending;
  const name = accountName(to);
  const idleCount = impact.idleThreads.length;
  const runningCount = impact.runningThreads.length;
  const shownIdle = impact.idleThreads.slice(0, SHOWN_CHATS);
  const moreIdle = idleCount - shownIdle.length;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{gt`Switch ${{ provider: driverName }} account?`}</DialogTitle>
          <DialogDescription>
            <T>
              New chats will use <Var>{name}</Var>. What about the ones you already have?
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {from === null ? null : (
            <p className="flex min-w-0 items-center gap-2 text-sm leading-5 text-muted-foreground">
              <span className="truncate">{accountName(from)}</span>
              <ArrowRightIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
              <span className="truncate text-foreground">{name}</span>
            </p>
          )}
          <ul className="flex flex-col gap-1.5 text-sm leading-5">
            {shownIdle.map((thread) => (
              <li key={thread.id} className="flex min-w-0 items-center gap-2">
                <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
                <span className="min-w-0 flex-1 truncate text-foreground">
                  {thread.title || String(thread.id)}
                </span>
              </li>
            ))}
            {moreIdle > 0 ? (
              <li className="ps-5.5 text-xs text-muted-foreground">
                {gt`and ${{ count: moreIdle }} more`}
              </li>
            ) : null}
            {runningCount > 0 ? (
              <li className="flex gap-2 text-xs leading-4.5 text-pretty text-muted-foreground">
                <DotMatrix mark="working" className="mt-px text-primary" />
                {m(
                  msg`${plural(
                    { count: runningCount },
                    {
                      one: part`${{ count: runningCount }} active session is currently running and will keep its current account so in-progress work is not interrupted.`,
                      other: part`${{ count: runningCount }} active sessions are currently running and will keep their current accounts so in-progress work is not interrupted.`,
                    },
                  )}`,
                )}
              </li>
            ) : null}
          </ul>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => onConfirm("keep-running")}>
            <T>Keep existing sessions</T>
          </Button>
          {idleCount > 0 ? (
            <DialogAction disabled={busy} onClick={() => onConfirm("restart-idle")}>
              <T>Restart idle sessions</T>
            </DialogAction>
          ) : null}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
