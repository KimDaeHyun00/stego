import type { EnvironmentId, LiveSwarmMember } from "@stego-dev/contracts";
import { formatModelSlugName } from "@stego-dev/shared/model";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useQuietThreadShell } from "~/state/entities";
import { swarmModelLabel, swarmWorkerAccount } from "../bots/botSwarmModels";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** What a member runs on: its model, and as an icon and in full on hover, whose account. */
export function MemberModel({
  member,
  environmentId,
  className,
}: {
  readonly member: Pick<LiveSwarmMember, "modelSelection" | "threadId">;
  readonly environmentId: EnvironmentId;
  readonly className?: string;
}) {
  const { modelSelection, threadId } = member;
  const settings = useEnvironmentSettings(environmentId);
  // A pool moves a member to another account on its own, and only its thread knows which.
  const shell = useQuietThreadShell(threadId === null ? null : { environmentId, threadId });
  const pools = settings?.providerPools ?? {};
  const account = swarmWorkerAccount(
    shell?.providerInstanceId ?? modelSelection.instanceId,
    modelSelection.poolId,
    settings?.providerInstances ?? {},
    pools,
  );
  const route = swarmModelLabel(modelSelection, pools, settings?.providerFailoverChains ?? {});
  return (
    <SharedTooltipTrigger
      render={
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground",
            className,
          )}
        />
      }
      label={[route, account.displayName].filter(Boolean).join(" · ")}
    >
      <ProviderInstanceIcon
        driverKind={account.driverKind}
        displayName={account.displayName}
        accentColor={account.accentColor}
        className="size-3.5"
        iconClassName="size-3.5"
      />
      <span className="min-w-0 truncate">{formatModelSlugName(modelSelection.model)}</span>
    </SharedTooltipTrigger>
  );
}
