import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { memo } from "react";

import { openContextMenu } from "../../contextMenuActions";
import { useHiddenNavigationEntries } from "../../hooks/useHiddenNavigationEntries";
import { cn } from "../../lib/utils";
import { useServerConfigs } from "../../state/entities";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { MachineLoadRows, useMachineLoad } from "../chat/ThreadDetailsMachineLoad";
import { UsageBar } from "../chat/UsageRow";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarVisibility,
} from "../ui/sidebar";
import { toastManager } from "../ui/toast";

/** How busy this computer is, until the user hides it. */
export const SidebarMachineLoad = memo(function SidebarMachineLoad() {
  const environmentId = useAtomValue(localEnvironmentIdAtom);
  const [hiddenEntries] = useHiddenNavigationEntries();
  return environmentId === null || hiddenEntries.includes("machineLoad") ? null : (
    <MachineLoadRow environmentId={environmentId} />
  );
});

/**
 * One line of numbers, after the resource strip in Sheprd's sidebar (Apache-2.0). Pressed, it lists
 * what they are made of, after Hermes Agent's status bar (MIT).
 */
function MachineLoadRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const [, setHiddenEntries] = useHiddenNavigationEntries();
  const load = useMachineLoad(environmentId, useSidebarVisibility());
  const machine = useServerConfigs().get(environmentId)?.environment.label;
  const gauges = [
    { label: "CPU", percent: load?.cpuPercent ?? null, tone: load?.cpuTone ?? null },
    {
      label: gt({ context: "short label of the memory in use, next to CPU and GPU" })`RAM`,
      percent: load?.memoryPercent ?? null,
      tone: load?.memoryTone ?? null,
    },
    ...(load === null || load.gpuPercent === null
      ? []
      : [{ label: "GPU", percent: load.gpuPercent, tone: null }]),
  ];
  const hide = () => {
    setHiddenEntries((hidden) => [...hidden, "machineLoad"]);
    toastManager.add({
      type: "success",
      title: gt`Hidden from the sidebar`,
      description: gt`Show it again in Settings → General → Navigation entries.`,
      actionProps: {
        children: gt`Undo`,
        onClick: () =>
          setHiddenEntries((hidden) => hidden.filter((entry) => entry !== "machineLoad")),
      },
    });
  };
  return (
    <SidebarMenu>
      <SidebarMenuItem className="@container">
        <Popover>
          <SharedTooltipTrigger
            render={
              <PopoverTrigger
                render={
                  <SidebarMenuButton
                    size="sm"
                    className="@max-[14rem]:h-auto"
                    onContextMenu={(event) =>
                      openContextMenu(event, [{ label: gt`Hide from the sidebar`, run: hide }])
                    }
                  />
                }
              />
            }
            label={gt`Machine load`}
            align="start"
          >
            <span className="flex flex-1 gap-x-3">
              {gauges.map(({ label, percent, tone }) => (
                <span key={label} className="flex min-w-0 flex-auto flex-col gap-0.5">
                  <span className="flex items-baseline justify-between gap-0.5 text-2xs @max-[14rem]:flex-col @max-[14rem]:gap-0">
                    <span className="truncate">{label}</span>
                    <span
                      className={cn(
                        // As wide as two digits, so the line holds still while they change.
                        "min-w-6 text-end tabular-nums @max-[14rem]:text-start",
                        tone === "error"
                          ? "text-error-foreground"
                          : tone === "warning"
                            ? "text-warning-foreground"
                            : "text-sidebar-foreground",
                      )}
                    >
                      {percent === null ? "–" : `${percent}%`}
                    </span>
                  </span>
                  <UsageBar fill={percent ?? 0} tone={tone} muted />
                </span>
              ))}
            </span>
          </SharedTooltipTrigger>
          <PopoverPopup side="top" align="start" padding="compact" width="md">
            <div className="flex items-baseline justify-between gap-3">
              <PopoverTitle>{gt`Machine load`}</PopoverTitle>
              <span className="truncate text-2xs text-muted-foreground">{machine}</span>
            </div>
            <p className="mt-1.5 text-2xs text-muted-foreground">
              <T>Everything running on this machine, not only Stego.</T>
            </p>
            {load === null ? null : (
              <div className="-mx-2.5 mt-2">
                <MachineLoadRows load={load} />
              </div>
            )}
          </PopoverPopup>
        </Popover>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
