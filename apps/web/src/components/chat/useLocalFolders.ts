import { PRIMARY_LOCAL_ENVIRONMENT_ID, type EnvironmentId } from "@stego-dev/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useState } from "react";

import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { readHostEnvironmentId } from "../../state/primaryEnvironment";
import { readPreparedConnection, usePreparedConnection } from "../../state/session";
import { toastManager } from "../ui/toast";
import { folderDropTarget, type FolderDropTarget } from "./folderDrop";

/** Folders on this computer, by the paths the environment's server knows them under. */
export function useLocalFolders(environmentId: EnvironmentId) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // A synchronous IPC read on desktop; the setting only changes with a restart, so read it once.
  const [localEnvironmentDisabledAtMount] = useState(isLocalEnvironmentDisabled);
  const preparedConnection = usePreparedConnection(environmentId);
  const pickFolder = window.desktopBridge?.pickFolder;

  const resolveTarget = () =>
    folderDropTarget({
      localEnvironmentDisabled: isLocalEnvironmentDisabled(),
      environmentId,
      primaryEnvironmentId,
      hostEnvironmentId: readHostEnvironmentId(),
      connection: readPreparedConnection(environmentId),
      isDesktopRenderer: window.desktopBridge !== undefined,
      primaryRunsInWsl:
        window.desktopBridge
          ?.getLocalEnvironmentBootstraps()
          .some(
            (bootstrap) =>
              bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID &&
              typeof bootstrap.runningDistro === "string",
          ) === true,
    });

  const resolveBackendPath = async (
    path: string,
    target: FolderDropTarget,
  ): Promise<string | null> => {
    if (typeof target === "string") return path;
    const converted = await window.desktopBridge
      ?.toLocalBackendPath(target.wslBackendId, path)
      .catch(() => null);
    return typeof converted === "string" && converted.length > 0 ? converted : null;
  };

  // The picker returns a path on this computer, so it is offered under the same rule as dropped
  // folders. It refuses to open while the local environment is off, even for a loopback server.
  const canPick =
    pickFolder !== undefined &&
    !localEnvironmentDisabledAtMount &&
    folderDropTarget({
      localEnvironmentDisabled: localEnvironmentDisabledAtMount,
      environmentId,
      primaryEnvironmentId,
      connection: Option.getOrNull(preparedConnection),
      isDesktopRenderer: true,
      // Only "remote" or not matters here; WSL conversion is decided when a folder is picked.
      primaryRunsInWsl: false,
    }) !== "remote";

  /** The folder the user picked, still as this computer names it, or null when there is none. */
  const pick = async (backendCwd: string | null) => {
    const target = resolveTarget();
    if (!pickFolder || target === "remote") return null;
    // backendCwd only names a folder here when no WSL conversion applies.
    const initialPath = target === "local" ? backendCwd : null;
    const path = await pickFolder(initialPath ? { initialPath } : undefined).catch(() => {
      toastManager.add({ type: "error", title: gt`Couldn't open the folder picker` });
      return null;
    });
    return path === null ? null : { path, target };
  };

  return { canPick, pick, resolveTarget, resolveBackendPath };
}
