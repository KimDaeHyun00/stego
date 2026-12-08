import type { ProviderInstanceId } from "@stego-dev/contracts";
import type { PoolPickerKey } from "../../providerPools";

export type ModelPickerTargetId = ProviderInstanceId | PoolPickerKey;

const MODEL_KEY_PREFIX = "model:";
const LEGACY_SECTION_KEY_PREFIX = "legacy-models:";
const SUB_PROVIDER_SECTION_KEY_PREFIX = "sub-provider:";

export function modelPickerModelKey(targetId: ModelPickerTargetId, slug: string): string {
  return `${MODEL_KEY_PREFIX}${targetId.length}:${targetId}${slug}`;
}

export function parseModelPickerModelKey(
  key: string,
): { targetId: ModelPickerTargetId; slug: string } | null {
  if (!key.startsWith(MODEL_KEY_PREFIX)) {
    return null;
  }
  const encoded = key.slice(MODEL_KEY_PREFIX.length);
  const separatorIndex = encoded.indexOf(":");
  if (separatorIndex === -1) {
    return null;
  }

  const instanceIdLengthText = encoded.slice(0, separatorIndex);
  if (!/^\d+$/.test(instanceIdLengthText)) {
    return null;
  }

  const instanceIdLength = Number(instanceIdLengthText);
  const value = encoded.slice(separatorIndex + 1);
  if (!Number.isSafeInteger(instanceIdLength) || instanceIdLength > value.length) {
    return null;
  }

  return {
    targetId: value.slice(0, instanceIdLength) as ModelPickerTargetId,
    slug: value.slice(instanceIdLength),
  };
}

export function modelPickerLegacySectionKey(targetId: ModelPickerTargetId): string {
  return `${LEGACY_SECTION_KEY_PREFIX}${targetId}`;
}

export function parseModelPickerLegacySectionKey(key: string): ModelPickerTargetId | null {
  return key.startsWith(LEGACY_SECTION_KEY_PREFIX)
    ? (key.slice(LEGACY_SECTION_KEY_PREFIX.length) as ModelPickerTargetId)
    : null;
}

export function modelPickerSubProviderSectionKey(
  targetId: ModelPickerTargetId,
  subProvider: string,
): string {
  return `${SUB_PROVIDER_SECTION_KEY_PREFIX}${targetId.length}:${targetId}${subProvider}`;
}
