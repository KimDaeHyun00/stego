import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@stego-dev/contracts";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";

import { useBotsEnvironmentId } from "~/state/bots";
import { useServerConfigs } from "~/state/entities";
import { useEnvironments, type EnvironmentPresentation } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { getAppModalReturnThreadTarget } from "../sidebar/mainAppLocation";
import type { WorkRecordTab } from "./workRecord.logic";

/** Whether this server keeps a work record and work rules. Older ones know of neither. */
export function useWorkRecordSupported(environmentId: EnvironmentId | null): boolean {
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return config?.environment.capabilities.workRecord === true;
}

/** The machines that keep one. */
export function useWorkRecordEnvironments(): ReadonlyArray<EnvironmentPresentation> {
  const { environments } = useEnvironments();
  const configs = useServerConfigs();
  return environments.filter(
    ({ environmentId }) => configs.get(environmentId)?.environment.capabilities.workRecord === true,
  );
}

/** What the window shows, held by its address so that Back finds it as it was left. */
export function useWorkRecordAddress() {
  const { tab: linksTab, environment, item } = useSearch({ from: "/_chat/work-record" });
  const tab: WorkRecordTab = linksTab ?? "checklist";
  const navigate = useNavigate();
  const environments = useWorkRecordEnvironments();
  const botsEnvironmentId = useBotsEnvironmentId();
  // The machine of the thread under the window, which is the one its user is thinking of.
  const [coveredEnvironmentId] = useState(() => {
    const target = getAppModalReturnThreadTarget();
    return target?.kind === "server" ? target.threadRef.environmentId : null;
  });
  const wanted = environment ?? coveredEnvironmentId ?? botsEnvironmentId;
  const show = (next: {
    readonly tab?: WorkRecordTab;
    readonly environment?: EnvironmentId;
    /** Left out, no entry is open. */
    readonly item?: string | undefined;
  }): void => {
    const nextTab = next.tab ?? tab;
    void navigate({
      to: "/work-record",
      search: {
        tab: nextTab === "links" ? nextTab : undefined,
        environment: next.environment ?? environment,
        item: next.item,
      },
      replace: true,
    });
  };
  return {
    tab,
    item,
    environments,
    chosen:
      environments.find(({ environmentId }) => environmentId === wanted) ?? environments.at(0),
    show,
  };
}
