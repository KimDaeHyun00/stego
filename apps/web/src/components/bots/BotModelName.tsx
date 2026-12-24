import type { Bot, EnvironmentId } from "@stego-dev/contracts";
import { useGT } from "gt-react";

import { MemberModel } from "../swarm/MemberModel";

/** What a bot runs on, and in full on hover, whose account. */
export function BotModelName({
  selection,
  environmentId,
}: {
  readonly selection: Bot["modelSelection"];
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  return selection === null ? (
    <span className="truncate text-xs text-muted-foreground">{gt`Automatic`}</span>
  ) : (
    <MemberModel
      member={{ modelSelection: selection, threadId: null }}
      environmentId={environmentId}
    />
  );
}
