import type { EnvironmentId, ModelSelection, ProjectId } from "@stego-dev/contracts";
import { pickModelSelection } from "@stego-dev/shared/model";
import { T, useGT } from "gt-react";
import { Link2Icon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Button } from "../ui/button";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { useBotModelOptions } from "./botModelOptions";

/**
 * The bot model picker: accounts and pools through the shared ProviderModelPicker, failover
 * chains and the automatic reset in one compact overflow menu. The running account at runtime is
 * the dispatcher's shell decision — this control only edits the bot's stored selection.
 */
export function BotModelPicker({
  environmentId,
  projectId,
  value,
  disabled,
  open,
  onOpenChange,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly value: ModelSelection | null;
  readonly disabled?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onChange: (selection: ModelSelection | null) => void;
}) {
  const gt = useGT();
  const {
    instanceEntries,
    activeInstanceId,
    modelOptionsByInstance,
    poolEntries,
    chains,
    activeChain,
    missingChainName,
  } = useBotModelOptions(environmentId, projectId, value);
  const [overflowOpen, setOverflowOpen] = useState(false);

  if (activeInstanceId === null) return null;

  const chainLabel =
    activeChain !== null
      ? activeChain.displayName
      : missingChainName !== null
        ? missingChainName
        : null;
  // A chain whose first hop no longer resolves — or one deleted or disabled after the bot picked
  // it — is named but marked unavailable, so the mismatch is resettable instead of looking live.
  const activeChainUnavailable =
    missingChainName !== null || (activeChain !== null && activeChain.selection === null);

  return (
    <span className="flex min-w-0 items-center">
      <ProviderModelPicker
        environmentId={environmentId}
        activeInstanceId={activeInstanceId}
        {...(value?.poolId !== undefined ? { activePoolId: value.poolId } : {})}
        model={value?.model ?? ""}
        lockedProvider={null}
        instanceEntries={instanceEntries}
        poolEntries={poolEntries}
        modelOptionsByInstance={modelOptionsByInstance}
        isComposerOwned={false}
        compact
        {...(disabled === true ? { disabled } : {})}
        {...(open !== undefined ? { open } : {})}
        {...(onOpenChange !== undefined ? { onOpenChange } : {})}
        {...(value === null ? { triggerLabel: gt`Automatic` } : {})}
        {...(chainLabel !== null
          ? {
              triggerDetail: chainLabel,
              triggerSuffix: (
                <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
                  <Link2Icon className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{chainLabel}</span>
                  {activeChainUnavailable ? (
                    <span className="shrink-0 text-xs">
                      <T>Unavailable</T>
                    </span>
                  ) : null}
                </span>
              ),
            }
          : {})}
        triggerClassName="min-w-0"
        onInstanceModelChange={(instanceId, model, target) => {
          // Re-picking the same model keeps its options; anything else starts clean. The pool
          // target replaces any previous pool, and an explicit account pick clears the chain.
          const picked = pickModelSelection(value, instanceId, model);
          onChange({
            instanceId,
            model,
            ...(picked.options !== undefined ? { options: picked.options } : {}),
            ...(target?.poolId !== undefined ? { poolId: target.poolId } : {}),
          });
        }}
      />
      {chains.length > 0 || value !== null ? (
        <Menu open={overflowOpen} onOpenChange={setOverflowOpen}>
          <MenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                aria-label={gt`Failover chains`}
              />
            }
          >
            <Link2Icon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end">
            {chains.length > 0 ? (
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Failover chains</T>
                </MenuGroupLabel>
                {chains.map((chain) => (
                  <MenuItem
                    key={chain.chainId}
                    disabled={chain.selection === null}
                    onClick={() => {
                      if (chain.selection === null) return;
                      // Re-picking the chain already running on the same account and model keeps
                      // its tuned options; a genuinely different target starts clean.
                      const sameTarget =
                        value !== null &&
                        value.instanceId === chain.selection.instanceId &&
                        value.model === chain.selection.model;
                      onChange(
                        sameTarget && value?.options !== undefined
                          ? { ...chain.selection, options: value.options }
                          : chain.selection,
                      );
                      setOverflowOpen(false);
                    }}
                  >
                    <Link2Icon aria-hidden className="text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{chain.displayName}</span>
                    {value?.chainId === chain.chainId ? (
                      <span className="text-xs text-muted-foreground">
                        <T>Active</T>
                      </span>
                    ) : chain.selection === null ? (
                      <span className="text-xs text-muted-foreground">
                        <T>Unavailable</T>
                      </span>
                    ) : null}
                  </MenuItem>
                ))}
              </MenuGroup>
            ) : null}
            {value !== null ? (
              <>
                {chains.length > 0 ? <MenuSeparator /> : null}
                <MenuItem
                  onClick={() => {
                    onChange(null);
                    setOverflowOpen(false);
                  }}
                >
                  <RotateCcwIcon aria-hidden className="text-muted-foreground" />
                  <T>Use automatic</T>
                </MenuItem>
              </>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : null}
    </span>
  );
}
