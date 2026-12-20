import { CheckIcon, CopyIcon, DownloadIcon, PenLineIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { APP_BASE_NAME } from "../../branding";
import { useEnvironmentThemeDefinitions } from "../../hooks/useEnvironmentTheme";
import { readThemeHalvesRaw } from "../../hooks/useTheme";
import {
  getThemeColorsForMode,
  getThemeDefinition,
  singleAppearanceOf,
  getThemeModes,
  getStandardThemeColors,
  removeCustomThemes,
  serializeThemeFile,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
  type ThemeHalves,
  T3_CHAT_THEME,
  EMBER_THEME,
  GROVE_THEME,
  IRIS_THEME,
  OCEAN_THEME,
} from "../../themePalette";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThemeImportDialog } from "./ThemeImportDialog";
import { ThemeLibraryRow, ThemeVariantReadout, ThemeVariantSelect } from "./ThemeLibraryRow";
import { ThemeModeSwitcher, type ThemeMode } from "./ThemeModeSwitcher";
import { SettingInfoDisclosure } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useThemeEditorStore } from "./themeEditorStore";
import { ThemeWireframe, type ThemeWireframePane } from "./ThemeWireframe";
import { T, useGT, plural, part } from "gt-react";

const MAINTAINER_THEMES: ReadonlyArray<ThemeDefinition> = [
  T3_CHAT_THEME,
  GROVE_THEME,
  OCEAN_THEME,
  EMBER_THEME,
  IRIS_THEME,
];

type ThemeLibraryPreview = {
  title: string;
  panes: ReadonlyArray<ThemeWireframePane>;
};

function collectionVariantLabels(themes: ReadonlyArray<ThemeDefinition>): ReadonlyArray<string> {
  if (themes.length === 0) return [];
  const words = themes.map((theme) => theme.label.trim().split(/\s+/));
  const firstWords = words[0]!;
  const sharedWordCount = firstWords.findIndex((word, index) =>
    words.some((labelWords) => labelWords[index]?.toLocaleLowerCase() !== word.toLocaleLowerCase()),
  );
  const prefixLength = sharedWordCount === -1 ? firstWords.length - 1 : sharedWordCount;

  return themes.map((theme, index) => {
    const shortLabel = words[index]?.slice(Math.max(0, prefixLength)).join(" ").trim();
    return shortLabel || theme.label;
  });
}

function downloadThemeFile(filename: string, contents: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // Delay revocation so browsers can open the download stream.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

function colorsForThemeMode(theme: ThemeDefinition, mode: ThemeAppearance): ThemeColors {
  return getThemeColorsForMode(theme, mode) ?? theme.colors;
}

function panesForTheme(theme: ThemeDefinition): ReadonlyArray<ThemeWireframePane> {
  const modes = getThemeModes(theme);
  const light = modes.includes("light") ? colorsForThemeMode(theme, "light") : null;
  const dark = modes.includes("dark") ? colorsForThemeMode(theme, "dark") : null;
  if (light && dark) {
    return [{ colors: light }, { colors: dark }];
  }
  const mode = modes[0] ?? theme.appearance;
  return [{ colors: colorsForThemeMode(theme, mode) }];
}

function colorsForThemeOwner(themeId: string | null, appearance: ThemeAppearance): ThemeColors {
  if (themeId === null) return getStandardThemeColors(appearance);
  const definition = getThemeDefinition(themeId);
  if (!definition) return getStandardThemeColors(appearance);
  return colorsForThemeMode(definition, appearance);
}

function ThemeActionButtons({
  label,
  collectionLabel,
  onEdit,
  onDuplicate,
  onDownload,
  onRemove,
}: {
  label: string;
  collectionLabel?: string | undefined;
  onEdit?: () => void;
  onDuplicate?: () => void;
  onDownload?: () => void;
  onRemove?: () => void;
}) {
  const gt = useGT();
  return (
    <>
      {onDuplicate ? (
        <SharedTooltipTrigger
          render={
            <Button
              aria-label={gt`Duplicate ${{ label }}`}
              size="icon-xs"
              variant="ghost"
              onClick={onDuplicate}
            >
              <CopyIcon />
            </Button>
          }
          label={gt`Duplicate theme`}
        />
      ) : null}
      {onEdit ? (
        <SharedTooltipTrigger
          render={
            <Button
              aria-label={gt`Edit ${{ label }}`}
              size="icon-xs"
              variant="ghost"
              onClick={onEdit}
            >
              <PenLineIcon />
            </Button>
          }
          label={gt`Edit theme`}
        />
      ) : null}
      {onDownload ? (
        <SharedTooltipTrigger
          render={
            <Button
              aria-label={gt`Export ${{ label }}`}
              size="icon-xs"
              variant="ghost"
              onClick={onDownload}
            >
              <DownloadIcon />
            </Button>
          }
          label={gt`Export theme file`}
        />
      ) : null}
      {onRemove ? (
        <SharedTooltipTrigger
          render={
            <Button
              aria-label={
                collectionLabel
                  ? gt`Remove themes from ${{ collectionLabel }}`
                  : gt`Remove ${{ label }}`
              }
              size="icon-xs"
              variant="ghost-destructive"
              onClick={onRemove}
            >
              <Trash2Icon />
            </Button>
          }
          label={collectionLabel ? gt`Remove themes` : gt`Remove theme`}
        />
      ) : null}
    </>
  );
}

function collectionThemeForMode(
  themes: ReadonlyArray<ThemeDefinition>,
  activeModesFor: (themeId: string) => ReadonlyArray<ThemeAppearance>,
  mode: ThemeAppearance,
): ThemeDefinition | null {
  return (
    themes.find(
      (theme) => activeModesFor(theme.id).includes(mode) && getThemeModes(theme).includes(mode),
    ) ??
    themes.find((theme) => getThemeModes(theme).includes(mode)) ??
    null
  );
}

function panesForCollection(
  themes: ReadonlyArray<ThemeDefinition>,
  activeModesFor: (themeId: string) => ReadonlyArray<ThemeAppearance>,
): ReadonlyArray<ThemeWireframePane> {
  const lightTheme = collectionThemeForMode(themes, activeModesFor, "light");
  const darkTheme = collectionThemeForMode(themes, activeModesFor, "dark");
  if (lightTheme && darkTheme) {
    return [
      { colors: colorsForThemeMode(lightTheme, "light") },
      { colors: colorsForThemeMode(darkTheme, "dark") },
    ];
  }
  const theme = lightTheme ?? darkTheme ?? themes[0];
  if (!theme) return [];
  return [{ colors: colorsForThemeMode(theme, lightTheme ? "light" : "dark") }];
}

function CustomThemeCollectionRow({
  themes,
  activeModesFor,
  onUse,
  onUseMode,
  onDuplicate,
  onEdit,
  onDownload,
  onRemove,
  onInspect,
  onInspectEnd,
  rowKey,
}: {
  themes: ReadonlyArray<ThemeDefinition>;
  activeModesFor: (themeId: string) => ReadonlyArray<ThemeAppearance>;
  onUse: (theme: ThemeDefinition) => void;
  onUseMode: (theme: ThemeDefinition, mode: ThemeAppearance) => void;
  onDuplicate: (theme: ThemeDefinition) => void;
  onEdit: (theme: ThemeDefinition) => void;
  onDownload: (theme: ThemeDefinition) => void;
  onRemove: (theme: ThemeDefinition) => void;
  onInspect: (preview: ThemeLibraryPreview) => void;
  onInspectEnd: () => void;
  rowKey: string;
}) {
  const gt = useGT();
  const [variantIndex, setVariantIndex] = useState(() => {
    const activeIndex = themes.findIndex((candidate) => activeModesFor(candidate.id).length > 0);
    return activeIndex < 0 ? 0 : activeIndex;
  });
  const theme = themes[0];
  if (!theme) return null;

  const collectionLabel = theme.collection?.label ?? theme.label;
  const variantLabels = collectionVariantLabels(themes);
  const activeModes = (["light", "dark"] as const).filter((mode) =>
    themes.some((candidate) => activeModesFor(candidate.id).includes(mode)),
  );
  const collectionModes = (["light", "dark"] as const).filter((mode) =>
    themes.some((candidate) => getThemeModes(candidate).includes(mode)),
  );
  const safeVariantIndex = Math.max(0, Math.min(variantIndex, themes.length - 1));
  const representativeTheme = themes[safeVariantIndex] ?? theme;
  const panes = panesForCollection(themes, activeModesFor);
  const defaultLightTheme = themes.find((candidate) => getThemeModes(candidate).includes("light"));
  const defaultDarkTheme = themes.find((candidate) => getThemeModes(candidate).includes("dark"));
  const selectCollectionDefaults = () => {
    if (themes.length === 1) {
      onUse(theme);
      return;
    }
    if (defaultLightTheme) onUseMode(defaultLightTheme, "light");
    if (defaultDarkTheme) onUseMode(defaultDarkTheme, "dark");
    setVariantIndex(0);
  };
  const selectVariant = (selected: ThemeDefinition, mode: ThemeAppearance) => {
    const selectedIndex = themes.findIndex((candidate) => candidate.id === selected.id);
    if (selectedIndex >= 0) setVariantIndex(selectedIndex);
    onUseMode(selected, mode);
  };

  const variantSelects = (["light", "dark"] as const).flatMap((mode) => {
    const options = themes.flatMap((candidate, themeIndex) =>
      getThemeModes(candidate).includes(mode)
        ? [
            {
              themeId: candidate.id,
              label: variantLabels[themeIndex] ?? candidate.label,
              active: activeModesFor(candidate.id).includes(mode),
              theme: candidate,
            },
          ]
        : [],
    );
    const onlyOption = options[0];
    if (!onlyOption) return [];
    if (options.length === 1) {
      if (!theme.collection) return [];
      return [<ThemeVariantReadout key={mode} label={onlyOption.theme.label} mode={mode} />];
    }
    return [
      <ThemeVariantSelect
        collectionLabel={collectionLabel}
        key={mode}
        mode={mode}
        onSelect={(themeId) => {
          const selected = themes.find((candidate) => candidate.id === themeId);
          if (selected) selectVariant(selected, mode);
        }}
        options={options}
      />,
    ];
  });

  return (
    <ThemeLibraryRow
      activeModes={activeModes}
      actions={
        <ThemeActionButtons
          collectionLabel={themes.length > 1 ? collectionLabel : undefined}
          label={representativeTheme.label}
          onDownload={() => onDownload(representativeTheme)}
          onDuplicate={() => onDuplicate(representativeTheme)}
          onEdit={() => onEdit(representativeTheme)}
          onRemove={() => onRemove(representativeTheme)}
        />
      }
      onInspect={() => onInspect({ title: collectionLabel, panes })}
      onInspectEnd={onInspectEnd}
      onUse={selectCollectionDefaults}
      onUseMode={(mode) => {
        const selected = collectionThemeForMode(themes, activeModesFor, mode);
        if (selected) selectVariant(selected, mode);
      }}
      preview={<ThemeWireframe className="h-16 sm:h-[4.5rem]" panes={panes} />}
      rowKey={rowKey}
      supportedModes={collectionModes}
      title={collectionLabel}
      useAriaLabel={
        themes.length > 1
          ? gt`Use ${{ collection: collectionLabel }} theme collection`
          : gt`Use ${{ label: collectionLabel }} theme`
      }
      variantControls={
        variantSelects.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2">{variantSelects}</div>
        ) : undefined
      }
    />
  );
}

export function ThemeLibrary({
  theme,
  setTheme,
  appearanceMode,
  setAppearanceMode,
  customThemes,
  initialAppearance,
  refreshTheme,
  isImportOpen,
  onImportOpenChange,
  themeHalves,
  setThemeHalf,
}: {
  theme: string;
  setTheme: (theme: string) => boolean;
  appearanceMode: ThemeMode;
  setAppearanceMode: (mode: ThemeMode) => boolean;
  customThemes: ReadonlyArray<ThemeDefinition>;
  initialAppearance: ThemeAppearance;
  refreshTheme: () => void;
  isImportOpen: boolean;
  onImportOpenChange: (open: boolean) => void;
  themeHalves: ThemeHalves | null;
  setThemeHalf: (appearance: ThemeAppearance, themeId: string | null) => boolean;
}) {
  const setting = useSearchableSetting();
  const gt = useGT();
  const themeLibraryTitle = setting("theme").title;
  const openThemeEditor = useThemeEditorStore((store) => store.openThemeEditor);
  const environmentThemes = useEnvironmentThemeDefinitions();
  const [inspectedPreview, setInspectedPreview] = useState<ThemeLibraryPreview | null>(null);
  const [themeRemovalTarget, setThemeRemovalTarget] = useState<{
    theme: ThemeDefinition;
    collectionThemes: ReadonlyArray<ThemeDefinition>;
  } | null>(null);
  const [isThemeRemovalOpen, setIsThemeRemovalOpen] = useState(false);
  const [themeIdsToRemove, setThemeIdsToRemove] = useState<ReadonlyArray<string>>([]);
  const themeIdsToRemoveSet = new Set(themeIdsToRemove);
  const removeDialogTheme = themeRemovalTarget?.theme;
  const removeDialogCollectionThemes = themeRemovalTarget?.collectionThemes ?? [];
  const canRemoveCollection = removeDialogCollectionThemes.length > 1;
  const removeDialogCollectionLabel =
    removeDialogTheme?.collection?.label ?? removeDialogTheme?.label;

  const notifyThemeSaveFailure = () => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Couldn’t save theme selection`,
        description: gt`Try again.`,
      }),
    );
  };

  const notifyThemeRemovalFailure = () => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Couldn’t remove theme`,
        description: gt`Try again.`,
      }),
    );
  };

  const persistTheme = (nextTheme: string) => {
    const didSave = setTheme(nextTheme);
    if (!didSave) notifyThemeSaveFailure();
    return didSave;
  };

  const handleRemoveTheme = (
    customTheme: ThemeDefinition,
    collectionThemes: ReadonlyArray<ThemeDefinition>,
  ) => {
    setThemeRemovalTarget({ theme: customTheme, collectionThemes });
    setThemeIdsToRemove(collectionThemes.length > 1 ? [] : [customTheme.id]);
    setIsThemeRemovalOpen(true);
  };

  const handleConfirmRemoveTheme = () => {
    if (!themeRemovalTarget) return;
    const removedIds = new Set(themeIdsToRemove);
    if (removedIds.size === 0) return;
    const removesBase = removedIds.has(getThemeDefinition(theme)?.id ?? "");
    // Read raw halves before persistTheme clears them; themeHalves omits published themes not yet streamed
    // in.
    const storedHalves = readThemeHalvesRaw();
    if (removesBase && !persistTheme(appearanceMode === "system" ? "system" : appearanceMode)) {
      return;
    }
    for (const appearance of ["light", "dark"] as const) {
      const half = storedHalves[appearance];
      if (half === undefined) continue;
      const next = half && removedIds.has(half) ? null : removesBase ? half : undefined;
      if (next !== undefined && !setThemeHalf(appearance, next)) {
        notifyThemeRemovalFailure();
        return;
      }
    }
    try {
      removeCustomThemes([...removedIds]);
    } catch {
      notifyThemeRemovalFailure();
      return;
    }
    setIsThemeRemovalOpen(false);
  };

  const baseCardId = getThemeDefinition(theme)?.id ?? null;
  const lightOwner = themeHalves?.light ?? baseCardId;
  const darkOwner = themeHalves?.dark ?? baseCardId;

  const assignHalf = (appearance: ThemeAppearance, cardId: string | null) => {
    const otherAppearance = appearance === "light" ? "dark" : "light";
    // To restore one default appearance, move the themed base to the opposite explicit half.
    if (cardId === null && baseCardId !== null) {
      // Read raw before persistTheme clears the mix; unstreamed published halves must not fall back to the
      // base.
      const otherOwner = readThemeHalvesRaw()[otherAppearance] ?? baseCardId;
      if (!persistTheme(appearanceMode === "system" ? "system" : appearanceMode)) return;
      if (!setThemeHalf(otherAppearance, otherOwner)) {
        setTheme(theme);
        notifyThemeSaveFailure();
      }
      return;
    }
    if (!setThemeHalf(appearance, cardId)) {
      notifyThemeSaveFailure();
    }
  };

  const activeThemeForAppearance =
    getThemeDefinition((initialAppearance === "light" ? lightOwner : darkOwner) ?? "") ?? null;

  const setMode = (mode: ThemeMode) => {
    if (!setAppearanceMode(mode)) notifyThemeSaveFailure();
  };

  const handlePairPick = (cardId: string | null) => (mode: ThemeAppearance) => {
    assignHalf(mode, cardId);
  };

  const pickedModesFor = (cardId: string | null): ThemeAppearance[] => {
    const modes: ThemeAppearance[] = [];
    if (lightOwner === cardId) modes.push("light");
    if (darkOwner === cardId) modes.push("dark");
    return modes;
  };

  const standardThemeLabel = APP_BASE_NAME;
  const standardLightColors = getStandardThemeColors("light");
  const standardDarkColors = getStandardThemeColors("dark");
  const activeLightColors = colorsForThemeOwner(lightOwner, "light");
  const activeDarkColors = colorsForThemeOwner(darkOwner, "dark");
  const ownerLabel = (owner: string | null) =>
    owner === null ? standardThemeLabel : (getThemeDefinition(owner)?.label ?? standardThemeLabel);
  const currentPreviewTitle =
    lightOwner === darkOwner
      ? ownerLabel(lightOwner)
      : `${ownerLabel(lightOwner)} / ${ownerLabel(darkOwner)}`;
  const currentPreviewPanes: ReadonlyArray<ThemeWireframePane> =
    appearanceMode === "system"
      ? [{ colors: activeLightColors }, { colors: activeDarkColors }]
      : [{ colors: appearanceMode === "dark" ? activeDarkColors : activeLightColors }];
  const shownPreview = inspectedPreview ?? {
    title: currentPreviewTitle,
    panes: currentPreviewPanes,
  };
  const inspectPreview = (preview: ThemeLibraryPreview) => setInspectedPreview(preview);
  const clearInspectedPreview = () => setInspectedPreview(null);

  const customThemeCollections = [
    ...customThemes
      .reduce((groups, customTheme) => {
        const groupId = customTheme.collection
          ? `collection:${customTheme.collection.id}`
          : `theme:${customTheme.id}`;
        const group = groups.get(groupId);
        if (group) group.push(customTheme);
        else groups.set(groupId, [customTheme]);
        return groups;
      }, new Map<string, ThemeDefinition[]>())
      .entries(),
  ];

  const duplicateProps = (themeId: string | null, label: string) => ({
    onDuplicate: () =>
      openThemeEditor({
        editingThemeId: null,
        seedThemeId: themeId,
        seedName: gt`${{ label }} copy`,
        initialAppearance,
      }),
  });

  return (
    <div className="px-0.5 pb-1 pt-1 sm:px-0">
      <div className="overflow-hidden rounded-xl border border-border/60 bg-card/40 shadow-xs/5">
        <section
          className="space-y-2.5 px-2.5 py-3 sm:px-4"
          aria-labelledby="appearance-mode-title"
        >
          <div>
            <h3 className="text-sm font-semibold text-foreground" id="appearance-mode-title">
              {setting("color-scheme").title}
            </h3>
          </div>
          <ThemeModeSwitcher
            darkColors={activeDarkColors}
            lightColors={activeLightColors}
            onChange={setMode}
            value={appearanceMode}
          />
        </section>

        <section
          aria-labelledby="theme-library-title"
          className="space-y-2.5 border-t border-border/50 px-2.5 py-3 sm:px-4"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <h3 className="min-w-0 text-sm font-semibold text-foreground" id="theme-library-title">
              {themeLibraryTitle}
            </h3>
            <SettingInfoDisclosure label={gt`${{ title: themeLibraryTitle }} details`}>
              {gt`Hover or focus to preview. Choose Use to save.`}
            </SettingInfoDisclosure>
          </div>

          <div className="rounded-lg border border-border/60 bg-muted/15 p-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 pb-2 text-xs">
              <span className="min-w-0 truncate font-medium text-foreground">
                {shownPreview.title}
              </span>
              <span
                className={inspectedPreview ? "font-medium text-primary" : "text-muted-foreground"}
                data-theme-preview-state={inspectedPreview ? "preview" : "current"}
              >
                {inspectedPreview ? gt`Preview` : gt`Current`}
              </span>
            </div>
            <ThemeWireframe detailed className="h-32 sm:h-40" panes={shownPreview.panes} />
            {shownPreview.panes.length > 1 ? (
              <div className="flex justify-between px-1 pt-1.5 text-2xs text-muted-foreground">
                <span>
                  <T>Light</T>
                </span>
                <span>
                  <T>Dark</T>
                </span>
              </div>
            ) : null}
          </div>

          <div className="overflow-hidden rounded-lg border border-border/60 bg-background/35 py-0.5 *:not-first:border-t *:not-first:border-border/50">
            <ThemeLibraryRow
              activeModes={pickedModesFor(null)}
              actions={
                <ThemeActionButtons
                  label={standardThemeLabel}
                  {...duplicateProps(null, standardThemeLabel)}
                />
              }
              onInspect={() =>
                inspectPreview({
                  title: standardThemeLabel,
                  panes: [{ colors: standardLightColors }, { colors: standardDarkColors }],
                })
              }
              onInspectEnd={clearInspectedPreview}
              onUse={() => persistTheme(appearanceMode === "system" ? "system" : appearanceMode)}
              onUseMode={handlePairPick(null)}
              preview={
                <ThemeWireframe
                  className="h-16 sm:h-[4.5rem]"
                  panes={[{ colors: standardLightColors }, { colors: standardDarkColors }]}
                />
              }
              rowKey="default"
              supportedModes={["light", "dark"]}
              title={standardThemeLabel}
              useAriaLabel={gt`Use ${{ label: standardThemeLabel }} theme`}
            />
            {MAINTAINER_THEMES.map((maintainerTheme) => {
              const panes = panesForTheme(maintainerTheme);
              return (
                <ThemeLibraryRow
                  activeModes={pickedModesFor(maintainerTheme.id)}
                  actions={
                    <ThemeActionButtons
                      label={maintainerTheme.label}
                      {...duplicateProps(maintainerTheme.id, maintainerTheme.label)}
                    />
                  }
                  key={maintainerTheme.id}
                  onInspect={() => inspectPreview({ title: maintainerTheme.label, panes })}
                  onInspectEnd={clearInspectedPreview}
                  onUse={() => persistTheme(maintainerTheme.id)}
                  onUseMode={handlePairPick(maintainerTheme.id)}
                  preview={<ThemeWireframe className="h-16 sm:h-[4.5rem]" panes={panes} />}
                  rowKey={`maintainer:${maintainerTheme.id}`}
                  supportedModes={getThemeModes(maintainerTheme)}
                  title={maintainerTheme.label}
                  useAriaLabel={gt`Use ${{ label: maintainerTheme.label }} theme`}
                />
              );
            })}
            {environmentThemes
              .filter(
                // Saved themes win id resolution; show only their card to avoid duplicate keys.
                (environmentTheme) =>
                  !customThemes.some((theme) => theme.id === environmentTheme.id),
              )
              .map((environmentTheme) => {
                const panes = panesForTheme(environmentTheme);
                return (
                  <ThemeLibraryRow
                    activeModes={pickedModesFor(environmentTheme.id)}
                    actions={
                      <ThemeActionButtons
                        label={environmentTheme.label}
                        {...duplicateProps(environmentTheme.id, environmentTheme.label)}
                      />
                    }
                    key={environmentTheme.id}
                    onInspect={() => inspectPreview({ title: environmentTheme.label, panes })}
                    onInspectEnd={clearInspectedPreview}
                    onUse={() => {
                      const half = singleAppearanceOf(environmentTheme);
                      if (half === null) persistTheme(environmentTheme.id);
                      else assignHalf(half, environmentTheme.id);
                    }}
                    onUseMode={handlePairPick(environmentTheme.id)}
                    preview={<ThemeWireframe className="h-16 sm:h-[4.5rem]" panes={panes} />}
                    rowKey={`environment:${environmentTheme.id}`}
                    supportedModes={getThemeModes(environmentTheme)}
                    title={environmentTheme.label}
                    useAriaLabel={gt`Use ${{ label: environmentTheme.label }} theme`}
                  />
                );
              })}
            {customThemeCollections.map(([collectionId, themes]) => (
              <CustomThemeCollectionRow
                activeModesFor={pickedModesFor}
                key={collectionId}
                onDownload={(customTheme) =>
                  downloadThemeFile(`${customTheme.id}.json`, serializeThemeFile(customTheme))
                }
                onDuplicate={(customTheme) =>
                  openThemeEditor({
                    editingThemeId: null,
                    seedThemeId: customTheme.id,
                    seedName: gt`${{ label: customTheme.label }} copy`,
                    initialAppearance,
                  })
                }
                onEdit={(customTheme) =>
                  openThemeEditor({
                    editingThemeId: customTheme.id,
                    seedThemeId: null,
                    seedName: null,
                    initialAppearance,
                  })
                }
                onInspect={inspectPreview}
                onInspectEnd={clearInspectedPreview}
                onRemove={(customTheme) => handleRemoveTheme(customTheme, themes)}
                onUse={(customTheme) => {
                  const modes = getThemeModes(customTheme);
                  if (modes.length === 1) assignHalf(modes[0]!, customTheme.id);
                  else persistTheme(customTheme.id);
                }}
                onUseMode={(customTheme, mode) => handlePairPick(customTheme.id)(mode)}
                rowKey={collectionId}
                themes={themes}
              />
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border/50 pt-2">
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                openThemeEditor({
                  editingThemeId: null,
                  seedThemeId: activeThemeForAppearance?.id ?? null,
                  seedName: null,
                  initialAppearance,
                })
              }
            >
              <T>Create theme</T>
            </Button>
            <Button size="xs" variant="ghost" onClick={() => onImportOpenChange(true)}>
              <T>Add theme</T>
            </Button>
          </div>
        </section>
      </div>

      <ThemeImportDialog
        onImportedMany={(importedThemes, { updated }) => {
          if (updated) refreshTheme();
          const title = updated
            ? gt`${plural(
                { count: importedThemes.length },
                {
                  "=1": part`${{ label: importedThemes[0]!.label }} updated`,
                  other: part`${{ count: importedThemes.length }} themes updated`,
                },
              )}`
            : gt`${plural(
                { count: importedThemes.length },
                {
                  "=1": part`${{ label: importedThemes[0]!.label }} added`,
                  other: part`${{ count: importedThemes.length }} themes added`,
                },
              )}`;
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title,
              description: importedThemes.map((imported) => imported.label).join(", "),
            }),
          );
        }}
        onImported={(importedTheme) => {
          const modes = getThemeModes(importedTheme);
          if (modes.length === 1) {
            assignHalf(modes[0]!, importedTheme.id);
            toastManager.add(
              stackedThreadToast({
                type: "success",
                title: gt`${{ label: importedTheme.label }} added`,
                description:
                  modes[0] === "light"
                    ? gt`It’s now your light theme.`
                    : gt`It’s now your dark theme.`,
              }),
            );
            return true;
          }
          if (!persistTheme(importedTheme.id)) return false;
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title: gt`${{ label: importedTheme.label }} added`,
              description: gt`It’s now active.`,
            }),
          );
          return true;
        }}
        onOpenChange={onImportOpenChange}
        open={isImportOpen}
      />
      <AlertDialog open={isThemeRemovalOpen} onOpenChange={setIsThemeRemovalOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {canRemoveCollection
                ? gt`Remove themes from “${{ removeDialogCollectionLabel }}”?`
                : gt`Remove “${{ label: removeDialogTheme?.label }}”?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {canRemoveCollection
                ? gt`Select the variants you want to remove. You can restore them by importing the extension again.`
                : gt`You can bring it back anytime by importing its JSON file.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {canRemoveCollection ? (
            <div className="grid max-h-72 grid-cols-1 gap-2 overflow-y-auto px-6 pb-6 sm:grid-cols-2">
              {removeDialogCollectionThemes.map((customTheme) => {
                const checked = themeIdsToRemoveSet.has(customTheme.id);
                const modes = getThemeModes(customTheme);
                const checkboxId = `remove-theme-${customTheme.id}`;
                return (
                  <label
                    className="group relative flex min-h-24 cursor-pointer items-center gap-3 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 has-checked:border-ring has-checked:bg-accent/20 hover:bg-muted/35"
                    htmlFor={checkboxId}
                    key={customTheme.id}
                  >
                    <span className="absolute right-2 top-2 inline-grid size-5 grid-cols-1 sm:size-4">
                      <input
                        checked={checked}
                        className="col-start-1 row-start-1 size-full appearance-none rounded-sm border border-input bg-background outline-none checked:border-primary checked:bg-primary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring checked:focus-visible:inset-ring-3 checked:focus-visible:inset-ring-background dark:not-checked:bg-input/32 forced-colors:appearance-auto"
                        id={checkboxId}
                        name="themes-to-remove"
                        type="checkbox"
                        onChange={(event) => {
                          const shouldRemove = event.currentTarget.checked;
                          setThemeIdsToRemove((current) =>
                            shouldRemove
                              ? [...current, customTheme.id]
                              : current.filter((themeId) => themeId !== customTheme.id),
                          );
                        }}
                      />
                      <CheckIcon className="pointer-events-none col-start-1 row-start-1 size-3.5 shrink-0 self-center justify-self-center stroke-primary-foreground opacity-0 group-has-checked:opacity-100 sm:size-3" />
                    </span>
                    <ThemeWireframe
                      className="h-14 w-24 shrink-0"
                      panes={panesForTheme(customTheme)}
                    />
                    <span className="min-w-0 flex-1 pr-5">
                      <span className="block truncate text-sm font-medium text-foreground">
                        {customTheme.label}
                      </span>
                      <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                        {modes.includes("light") ? <T>Light</T> : null}
                        {modes.length > 1 ? <span aria-hidden>+</span> : null}
                        {modes.includes("dark") ? <T>Dark</T> : null}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              disabled={themeIdsToRemove.length === 0}
              variant="destructive"
              onClick={handleConfirmRemoveTheme}
            >
              {canRemoveCollection
                ? themeIdsToRemove.length > 0
                  ? gt`Remove selected (${{ count: themeIdsToRemove.length }})`
                  : gt`Remove selected`
                : gt`Remove theme`}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}
