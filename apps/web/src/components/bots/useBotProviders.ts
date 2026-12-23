import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@stego-dev/contracts";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { providerInstanceEntriesFor } from "~/providerInstances";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "~/state/server";

/** The accounts a bot could run on, and whether the server has said there are none. */
export function useBotProviders(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  // Undefined means the providers frame has not arrived yet — an empty list only means "no
  // models" once the server has actually answered, otherwise the notice flashes on every load.
  const loaded = providers !== undefined;
  const entries = providerInstanceEntriesFor(
    providers ?? EMPTY_SERVER_PROVIDERS,
    settings,
    projectId,
  );
  return { loaded, entries, noneConnected: loaded && entries.length === 0 };
}
