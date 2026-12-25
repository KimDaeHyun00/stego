import { useAtomValue } from "@effect/atom-react";
import {
  clampManagedRuntimeMode,
  resolveProviderInstanceEnabled,
  type Bot,
  type EnvironmentId,
} from "@stego-dev/contracts";
import { resolveProjectSettings } from "@stego-dev/shared/projectSettings";
import { fallbackTextGenerationModelSelection } from "@stego-dev/shared/serverSettings";
import { useMessages } from "gt-react";

import { useEnvironmentSettings } from "~/hooks/useSettings";
import { useManagedPolicy } from "~/state/managedPolicy";
import { serverEnvironment } from "~/state/server";
import { resolveCompatibleRuntimeMode, resolveRuntimeModeOptions } from "../chat/runtimeModeConfig";

/** The permission mode a bot really runs in, and the modes its owner can choose from. */
export function useBotRuntimeMode(environmentId: EnvironmentId, bot: Bot) {
  const messages = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const managedPolicy = useManagedPolicy(environmentId);
  // A bot without a model of its own runs on what the server picks: the project default, then the
  // first provider that is on.
  const selection =
    bot.modelSelection ??
    resolveProjectSettings(settings, bot.projectId).settings.defaultModelSelection ??
    fallbackTextGenerationModelSelection(settings.providerInstances, (instanceId, driver) =>
      resolveProviderInstanceEnabled(
        settings.providerInstances[instanceId] ?? { driver, config: {} },
      ),
    );
  const { mode, modes } = resolveCompatibleRuntimeMode(
    clampManagedRuntimeMode(managedPolicy, bot.runtimeMode) ?? bot.runtimeMode,
    providers?.find((provider) => provider.instanceId === selection?.instanceId)
      ?.supportedRuntimeModes,
  );
  return { mode, options: resolveRuntimeModeOptions(modes, managedPolicy, messages) };
}
