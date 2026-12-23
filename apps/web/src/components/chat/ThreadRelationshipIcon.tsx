import type { ProviderDriverKind, ServerProvider } from "@stego-dev/contracts";
import { msg } from "gt-react";
import { BotIcon, type LucideIcon } from "lucide-react";
import { m, type MessageResolver } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { shouldShowInstanceBadge, type ProviderInstanceEntry } from "../../providerInstances";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

function agentStatusMark(status: string): DotMatrixMark {
  switch (status) {
    case "preparing":
    case "starting":
      return "connecting";
    case "running":
    case "in_progress":
      return "working";
    case "pending":
    case "queued":
    case "waiting":
    case "blocked":
      return "queued";
    case "completed":
    case "resolved_native":
    case "resolved_portable":
    case "consumed":
      return "done";
    case "failed":
    case "error":
      return "failed";
    case "cancelled":
    case "interrupted":
    case "rolled_back":
    case "superseded":
      return "stopped";
    default:
      return "idle";
  }
}

/** How an agent stands, moving while it is at work. Put its status in words beside it. */
export function AgentStatusMark({
  status,
  className,
}: {
  readonly status: string;
  readonly className?: string;
}) {
  const mark = agentStatusMark(status);
  return (
    <DotMatrix mark={mark} className={cn(mark === "done" && "text-muted-foreground", className)} />
  );
}

export function threadRelationshipStatusLabel(
  status: string | null,
  resolve: MessageResolver = m,
): string {
  switch (status) {
    case "preparing":
    case "starting":
      return resolve(msg({ context: "agent status" })`Starting`);
    case "running":
    case "in_progress":
      return resolve(msg({ context: "agent status" })`Running`);
    case "pending":
    case "queued":
      return resolve(msg({ context: "agent status" })`Queued`);
    case "waiting":
    case "blocked":
      return resolve(msg({ context: "agent status" })`Waiting`);
    case "completed":
      return resolve(msg({ context: "agent status" })`Done`);
    case "failed":
    case "error":
      return resolve(msg({ context: "agent status" })`Failed`);
    case "cancelled":
    case "interrupted":
      return resolve(msg({ context: "agent status" })`Stopped`);
    case "rolled_back":
      return resolve(msg({ context: "agent status" })`Reverted`);
    case "resolved_native":
      return resolve(msg({ context: "agent status" })`Resolved (native)`);
    case "resolved_portable":
      return resolve(msg({ context: "agent status" })`Resolved (portable)`);
    case "consumed":
      return resolve(msg({ context: "agent status" })`Consumed`);
    case "superseded":
      return resolve(msg({ context: "agent status" })`Superseded`);
    case "idle":
      return resolve(msg({ context: "agent status" })`Idle`);
    default:
      return resolve(msg({ context: "agent status" })`Unknown`);
  }
}

export function ThreadRelationshipIcon({
  driver,
  provider,
  providerEntries = [],
  fallbackIcon: FallbackIcon = BotIcon,
}: {
  driver?: ProviderDriverKind | undefined;
  provider?: ServerProvider | undefined;
  providerEntries?: ReadonlyArray<ProviderInstanceEntry>;
  fallbackIcon?: LucideIcon;
}) {
  const iconClassName = "size-4 shrink-0 text-muted-foreground";
  const entry = driver
    ? providerEntries.find((candidate) => candidate.instanceId === provider?.instanceId)
    : undefined;
  const showInstanceBadge = entry !== undefined && shouldShowInstanceBadge(entry, providerEntries);
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      {driver ? (
        <ProviderInstanceIcon
          driverKind={driver}
          displayName={entry?.displayName ?? provider?.displayName ?? driver}
          accentColor={entry?.accentColor}
          acpRegistryAgentId={entry?.acpRegistryAgentId}
          acpRegistryIconUrl={entry?.acpRegistryIconUrl ?? provider?.iconUrl}
          showBadge={showInstanceBadge}
          size="compact"
          iconClassName={iconClassName}
          className="z-auto"
        />
      ) : (
        <FallbackIcon className={iconClassName} />
      )}
    </span>
  );
}
