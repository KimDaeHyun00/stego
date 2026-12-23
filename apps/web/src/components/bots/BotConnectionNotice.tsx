import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { useEnvironmentStateHeldFor } from "~/hooks/useEnvironmentDisconnectDelay";
import { cn } from "~/lib/utils";
import type { EnvironmentPresentation } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { ENVIRONMENT_RECONNECT_WARNING_GRACE_MS } from "../ChatView.logic";
import { DotMatrix } from "../DotMatrix";
import { Button, InlineButton } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { toastManager } from "../ui/toast";
import { BotAvatar } from "./BotAvatar";

function useServerAway(environment: EnvironmentPresentation) {
  const gt = useGT();
  const retryNow = useAtomCommand(environmentCatalog.retryNow, { reportFailure: false });
  const { phase, awaitingApproval } = environment.connection;
  const trying = phase === "connecting" || phase === "reconnecting";
  const label = awaitingApproval
    ? gt`${{ environment: environment.label }} is waiting to approve this device`
    : trying
      ? gt`${{ environment: environment.label }} is reconnecting`
      : gt`${{ environment: environment.label }} is offline`;
  const retry = async () => {
    const result = await retryNow(environment.environmentId);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not reconnect environment`,
      ...(failure instanceof Error ? { description: failure.message } : {}),
    });
  };
  return { away: phase !== "connected", trying, label, retry };
}

/** The server went away. What is on screen stays; this says so until it is back. */
export function BotConnectionNotice({
  environment,
}: {
  readonly environment: EnvironmentPresentation;
}) {
  const { away, trying, label, retry } = useServerAway(environment);
  const noticed = useEnvironmentStateHeldFor(
    away ? environment.environmentId : null,
    ENVIRONMENT_RECONNECT_WARNING_GRACE_MS,
  );
  const [wasNoticed, setWasNoticed] = useState(false);
  if (noticed && !wasNoticed) setWasNoticed(true);
  if (!wasNoticed) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-16 z-20 flex justify-center px-4">
      <div
        role="status"
        data-open={noticed || undefined}
        className={cn(
          "surface-glass flex min-h-9 max-w-full min-w-0 items-center gap-2.5 rounded-full border border-border/60 px-3.5 py-1.5 text-xs shadow-md",
          "invisible -translate-y-4 opacity-0 transition-[opacity,translate,visibility] delay-1400 duration-450 ease-spring motion-reduce:transition-none",
          "data-open:pointer-events-auto data-open:visible data-open:translate-y-0 data-open:opacity-100 data-open:delay-0 data-open:starting:-translate-y-4 data-open:starting:opacity-0",
        )}
      >
        {noticed ? (
          <>
            <DotMatrix mark={trying ? "connecting" : "problem"} />
            <span className="min-w-0 truncate text-foreground">{label}</span>
            <InlineButton tone="muted" onClick={() => void retry()}>
              <T>Retry now</T>
            </InlineButton>
          </>
        ) : (
          <>
            <DotMatrix mark="done" />
            <span className="text-foreground">
              <T>Connected again</T>
            </span>
          </>
        )}
      </div>
    </div>
  );
}

/** Nothing of this server is on screen yet, and it cannot be asked. */
export function BotServerAway({ environment }: { readonly environment: EnvironmentPresentation }) {
  const { trying, label, retry } = useServerAway(environment);
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyMedia>
          <BotAvatar hue={222} still={!trying} className="size-24" large />
        </EmptyMedia>
        <EmptyTitle>{label}</EmptyTitle>
        <EmptyDescription>
          <T>Your bots show up here as soon as it answers.</T>
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" size="sm" onClick={() => void retry()}>
          <T>Retry now</T>
        </Button>
      </EmptyContent>
    </Empty>
  );
}
