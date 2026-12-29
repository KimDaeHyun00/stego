import type { OrchestrationV2TurnItem } from "@stego-dev/contracts";

export function claudeLimitNotice(item: OrchestrationV2TurnItem | undefined) {
  return item?.type === "system_notice" &&
    item.parentItemId === null &&
    item.providerTurnId !== null &&
    item.nativeItemRef?.driver === "claudeAgent" &&
    item.nativeItemRef.nativeId?.startsWith(`usage-limit:${item.providerTurnId}:`)
    ? item.message
    : null;
}
