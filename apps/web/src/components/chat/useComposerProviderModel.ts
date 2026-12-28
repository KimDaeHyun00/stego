import {
  type DraftId,
  deriveEffectiveComposerModelState,
  useComposerDraftModelState,
} from "../../composerDraftStore";
import { draftModelSelectionApplies } from "../../lib/chatThreadActions";
import {
  type ModelSelection,
  type ProjectId,
  ProviderDriverKind,
  type ScopedThreadRef,
  type ServerProvider,
  type WorkRule,
} from "@stego-dev/contracts";
import { createModelSelection } from "@stego-dev/shared/model";
import { resolveWorkRuleModel } from "@stego-dev/shared/workRules";
import {
  NO_PROVIDER_MODEL_SELECTION,
  providerInstanceEntriesFor,
  type ProviderInstanceEntry,
} from "../../providerInstances";
import { derivePoolPickerEntries } from "../../providerPools";
import { type UnifiedSettings } from "@stego-dev/contracts/settings";
import { getComposerPromptInjectionState, getComposerProviderState } from "./composerProviderState";
import { resolveComposerProviderSelection } from "../ChatView.logic";

const NO_PROVIDER_MODELS: ServerProvider["models"] = [];

/**
 * The provider instances the composer offers, which one is selected, and the model and options
 * the draft resolves to on it. The draft store is read first so every derivation follows the only
 * hook here; in the composer body they would straddle its later hooks and lose their cache.
 */
export function useComposerProviderModel(
  input: Omit<Parameters<typeof resolveComposerProviderSelection>[0], "entries"> & {
    readonly providerStatuses: ReadonlyArray<ServerProvider>;
    readonly settings: UnifiedSettings;
    readonly activeProjectId: ProjectId | null;
    readonly threadRef: ScopedThreadRef | DraftId;
    readonly threadModelSelection: ModelSelection | null | undefined;
    readonly projectModelSelection: ModelSelection | null | undefined;
    readonly promptInjectionState: ReturnType<typeof getComposerPromptInjectionState>;
    readonly threadStarted: boolean;
    /** The rules that may choose the model of a draft nobody chose one for. */
    readonly workRules: ReadonlyArray<WorkRule>;
  },
) {
  const {
    providerStatuses,
    settings,
    activeProjectId,
    threadRef,
    threadModelSelection,
    projectModelSelection,
    promptInjectionState,
    candidateInstanceIds,
    lockedProvider,
    lockedInstanceId,
    threadStarted,
    workRules,
  } = input;
  const storedDraft = useComposerDraftModelState(threadRef);
  const providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry> = providerInstanceEntriesFor(
    providerStatuses,
    settings,
    activeProjectId,
  );
  const poolEntries = derivePoolPickerEntries({
    pools: settings.providerPools,
    instanceEntries: providerInstanceEntries,
  });
  const resolve = (draft: typeof storedDraft) => {
    const selection = resolveComposerProviderSelection({
      entries: providerInstanceEntries,
      candidateInstanceIds: [
        draftModelSelectionApplies(draft, threadStarted) ? draft.activeProvider : null,
        ...candidateInstanceIds,
      ],
      lockedProvider,
      lockedInstanceId,
    });
    const selectedInstanceId =
      selection.selectedProviderEntry?.instanceId ?? NO_PROVIDER_MODEL_SELECTION.instanceId;
    const selectedProvider: ProviderDriverKind =
      selection.selectedProviderEntry?.driverKind ?? selection.requestedDriverKind;
    const modelState = deriveEffectiveComposerModelState({
      draft,
      threadStarted,
      providers: providerStatuses,
      selectedProvider,
      selectedInstanceId,
      requestedInstanceId: selection.requestedInstanceId,
      threadModelSelection,
      projectModelSelection,
      settings,
    });
    return { selection, selectedInstanceId, selectedProvider, modelState };
  };
  const unruled = resolve(storedDraft);
  const ruled =
    threadStarted || storedDraft.modelSelectionExplicit
      ? null
      : resolveWorkRuleModel({
          rules: workRules,
          surface: "code",
          projectId: activeProjectId,
          providers: providerStatuses,
          base: createModelSelection(
            unruled.selectedInstanceId,
            unruled.modelState.selectedModel,
            unruled.modelState.modelOptions?.[unruled.selectedInstanceId],
            unruled.modelState.selectedPoolId,
          ),
        });
  const { selection, selectedInstanceId, selectedProvider, modelState } =
    ruled?.type === "ready"
      ? resolve({
          activeProvider: ruled.selection.instanceId,
          modelSelectionByProvider: {
            ...storedDraft.modelSelectionByProvider,
            [ruled.selection.instanceId]: ruled.selection,
          },
          modelSelectionExplicit: true,
        })
      : unruled;
  const selectedProviderModels = selection.selectedProviderEntry?.models ?? NO_PROVIDER_MODELS;
  const composerProviderState = getComposerProviderState({
    provider: selectedProvider,
    model: modelState.selectedModel,
    models: selectedProviderModels,
    promptInjectionState,
    modelOptions: modelState.modelOptions?.[selectedInstanceId],
  });
  const selectedPoolId =
    modelState.selectedPoolId !== undefined &&
    poolEntries.some((pool) => pool.poolId === modelState.selectedPoolId)
      ? modelState.selectedPoolId
      : undefined;
  return {
    providerInstanceEntries,
    poolEntries,
    ...selection,
    selectedInstanceId,
    selectedProvider,
    selectedProviderModels,
    composerModelOptions: modelState.modelOptions,
    selectedModel: modelState.selectedModel,
    selectedPoolId,
    selectedChainId: modelState.selectedChainId,
    selectedChainHopIndex: modelState.selectedChainHopIndex,
    composerProviderState,
    unmetRule: ruled?.type === "unavailable" ? ruled : null,
  };
}
