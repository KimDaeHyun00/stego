import type { CSSProperties } from "react";
import { useId, useState } from "react";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import {
  DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
  DEFAULT_UNIFIED_SETTINGS,
  type ChatWidth,
  type HtmlPreviewWidth,
  type EffortDisplay,
  type EnvironmentIdentificationMode,
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
  MIN_PANEL_ANIMATION_DURATION_MS,
} from "@stego-dev/contracts/settings";
import {
  resolveEnvironmentIdentificationBackdropVariant,
  resolveSidebarStageBackdropVariant,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { useCustomThemes } from "../../hooks/useCustomThemes";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { useTheme } from "../../hooks/useTheme";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ThemeLibrary } from "./ThemeSettings";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { AdvancedSettings } from "./AdvancedSettings";
import { PanelAnimationsPreview } from "./PanelAnimationsPreview";
import { TypographySection } from "./TypographySettings";
import { ThreadDetailsItemsRow } from "./ThreadDetailsItemsRow";
import { SidebarRowLayoutRow } from "./SidebarRowLayoutRow";

const ENVIRONMENT_IDENTIFICATION_LABELS: Record<EnvironmentIdentificationMode, string> = {
  artwork: msg("Stego halftone"),
  "nightly-artwork": msg("Nightly artwork"),
  "dev-artwork": msg("Dev artwork"),
  pill: msg("Version pill"),
  none: msg("None"),
};

const ENVIRONMENT_IDENTIFICATION_OPTIONS: ReadonlyArray<
  readonly [EnvironmentIdentificationMode, string]
> = [
  ["artwork", ENVIRONMENT_IDENTIFICATION_LABELS.artwork],
  ["nightly-artwork", ENVIRONMENT_IDENTIFICATION_LABELS["nightly-artwork"]],
  ["dev-artwork", ENVIRONMENT_IDENTIFICATION_LABELS["dev-artwork"]],
  ["pill", ENVIRONMENT_IDENTIFICATION_LABELS.pill],
  ["none", ENVIRONMENT_IDENTIFICATION_LABELS.none],
];

const CHAT_WIDTH_LABELS: Record<ChatWidth, string | Msg> = {
  comfortable: msg("Comfortable"),
  wide: msg("Wide"),
  full: msg({ context: "chat width" })`Full`,
};

const HTML_PREVIEW_WIDTH_LABELS: Record<HtmlPreviewWidth, string | Msg> = {
  chat: msg({ context: "HTML preview width" })`Match chat`,
  wide: CHAT_WIDTH_LABELS.wide,
  full: CHAT_WIDTH_LABELS.full,
};

const EFFORT_DISPLAY_LABELS: Record<EffortDisplay, string | Msg> = {
  label: msg({ context: "show effort as a word" })`Word`,
  bars: msg({ context: "show effort as bars" })`Bars`,
};

function FrostedWorkspacePreview({ enabled }: { enabled: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="relative block h-12 w-[5.5rem] shrink-0 overflow-hidden rounded-lg border border-border/60 shadow-xs/5"
      data-frosted-workspace-preview={enabled ? "on" : "off"}
      style={{
        background:
          "linear-gradient(90deg, #08090c 0%, #101216 49.8%, #e7eef7 50.2%, #f7fbff 100%)",
      }}
    >
      <span
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 27% 24%, rgb(67 140 255 / 46%) 0%, rgb(67 140 255 / 16%) 32%, transparent 66%), radial-gradient(circle at 78% 78%, rgb(157 210 255 / 20%) 0%, transparent 48%)",
        }}
      />
      <span className="absolute bottom-1.5 left-1.5 top-1.5 w-1.5 rounded-full bg-black/30" />
      <span className="absolute bottom-1.5 right-1.5 top-1.5 w-1.5 rounded-full bg-white/45" />
      <span
        className="absolute inset-x-3 top-3 h-6 rounded-md border transition-[border-color,box-shadow] motion-reduce:transition-none"
        data-frosted-workspace-pane
        style={{
          background: enabled
            ? "linear-gradient(90deg, rgb(8 9 12 / 48%), rgb(229 242 255 / 42%))"
            : "linear-gradient(90deg, rgb(8 9 12 / 94%), rgb(241 247 253 / 96%))",
          borderColor: enabled ? "rgb(114 178 255 / 64%)" : "rgb(107 122 140 / 34%)",
          boxShadow: enabled
            ? "inset 0 1px 0 rgb(218 238 255 / 42%), 0 7px 16px rgb(0 0 0 / 28%)"
            : "0 3px 8px rgb(0 0 0 / 14%)",
          backdropFilter: enabled ? "blur(2px) saturate(1.12)" : "none",
          WebkitBackdropFilter: enabled ? "blur(2px) saturate(1.12)" : "none",
        }}
      />
      <span
        className="absolute left-5 top-[1.05rem] h-0.5 w-4 rounded-full"
        style={{ background: "#e6f1ff" }}
      />
      <span
        className="absolute left-5 top-[1.48rem] h-0.5 w-2.5 rounded-full"
        style={{ background: "#94a7bd" }}
      />
      <span
        className="absolute right-5 top-[1.05rem] h-0.5 w-4 rounded-full"
        style={{ background: "#101216" }}
      />
      <span
        className="absolute right-5 top-[1.48rem] h-0.5 w-2.5 rounded-full"
        style={{ background: "#596879" }}
      />
    </span>
  );
}

function DuskLandscapePreview({ enabled }: { enabled: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const skyId = `${id}-sky`;
  const moonDotsId = `${id}-moon-dots`;
  const distantDotsId = `${id}-distant-dots`;
  const nearDotsId = `${id}-near-dots`;

  return (
    <span
      aria-hidden="true"
      className="relative block h-12 w-[5.5rem] shrink-0 overflow-hidden rounded-lg border border-border/60 shadow-xs/5"
      data-dusk-landscape-preview={enabled ? "on" : "off"}
    >
      <svg className="block size-full" viewBox="0 0 88 48">
        <defs>
          <linearGradient id={skyId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor={enabled ? "#05070a" : "#101010"} />
            <stop offset="0.58" stopColor={enabled ? "#08090c" : "#161616"} />
            <stop offset="1" stopColor={enabled ? "#101216" : "#1c1c1c"} />
          </linearGradient>
          <pattern id={moonDotsId} width="2.4" height="2.4" patternUnits="userSpaceOnUse">
            <circle cx="0.8" cy="0.8" r="0.52" fill={enabled ? "#b9dcff" : "#767676"} />
          </pattern>
          <pattern id={distantDotsId} width="2.8" height="2.8" patternUnits="userSpaceOnUse">
            <circle cx="0.9" cy="0.9" r="0.48" fill={enabled ? "#2f68c4" : "#646464"} />
          </pattern>
          <pattern id={nearDotsId} width="2.7" height="2.7" patternUnits="userSpaceOnUse">
            <circle cx="0.9" cy="0.9" r="0.55" fill={enabled ? "#438cff" : "#707070"} />
          </pattern>
        </defs>
        <rect width="88" height="48" fill={`url(#${skyId})`} />
        <circle
          cx="66"
          cy="18"
          data-dusk-landscape-moon
          fill={`url(#${moonDotsId})`}
          opacity={enabled ? 0.95 : 0.34}
          r="7.4"
        />
        <path
          d="M0 31L6 28L13 29L21 20L29 27L36 24L44 30L52 26L61 32L70 29L88 31L88 36L0 36Z"
          fill={`url(#${distantDotsId})`}
          opacity={enabled ? 0.72 : 0.36}
        />
        <path
          d="M0 36L8 33L17 34L25 30L34 33L43 31L52 35L61 32L72 35L80 33L88 34L88 42L0 42Z"
          fill={`url(#${nearDotsId})`}
          opacity={enabled ? 0.82 : 0.4}
        />
        <line
          x1="1"
          x2="87"
          y1="38.2"
          y2="37.4"
          stroke={enabled ? "#438cff" : "#5f5f5f"}
          strokeDasharray="0.1 4"
          strokeLinecap="round"
          strokeWidth="1"
          opacity={enabled ? 0.5 : 0.26}
        />
        <line
          x1="1"
          x2="87"
          y1="43"
          y2="42.5"
          stroke={enabled ? "#2f68c4" : "#555555"}
          strokeDasharray="0.1 4.5"
          strokeLinecap="round"
          strokeWidth="1"
          opacity={enabled ? 0.36 : 0.2}
        />
      </svg>
    </span>
  );
}

export function AppearanceSettingsPanel() {
  const searchableSetting = useSearchableSetting();
  const {
    appearanceMode,
    refreshTheme,
    resolvedTheme,
    setAppearanceMode,
    setTheme,
    setThemeHalf,
    theme,
    themeHalves,
  } = useTheme();
  const gt = useGT();
  const m = useMessages();
  const customThemes = useCustomThemes();
  const [isImportThemeOpen, setIsImportThemeOpen] = useState(false);
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const environmentStageLabel = useEnvironmentStageLabel();
  const environmentStageVariant = resolveSidebarStageBackdropVariant(environmentStageLabel);
  const environmentIdentificationLabel = m(
    ENVIRONMENT_IDENTIFICATION_OPTIONS.find(
      ([value]) => value === settings.environmentIdentificationMode,
    )?.[1] ?? ENVIRONMENT_IDENTIFICATION_LABELS[settings.environmentIdentificationMode],
  );
  const effectiveEnvironmentIdentificationMode = useEnvironmentIdentificationMode();
  const themeHidesEnvironmentArtwork =
    effectiveEnvironmentIdentificationMode === "pill" &&
    resolveEnvironmentIdentificationBackdropVariant(settings.environmentIdentificationMode) !==
      null;
  const environmentIdentificationDescription = themeHidesEnvironmentArtwork
    ? environmentStageVariant
      ? gt`Dev/Nightly artwork needs a built-in theme; this theme shows the version pill.`
      : gt`Dev/Nightly artwork needs a built-in theme; this theme hides it.`
    : null;
  const glassOpacityRatio =
    (settings.glassOpacity - MIN_GLASS_OPACITY) / (MAX_GLASS_OPACITY - MIN_GLASS_OPACITY);
  const glassOpacitySliderStyle = {
    "--settings-slider-progress": `${glassOpacityRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - glassOpacityRatio}rem`,
  } as CSSProperties;
  const appearanceContrastRatio =
    (settings.appearanceContrast - MIN_APPEARANCE_CONTRAST) /
    (MAX_APPEARANCE_CONTRAST - MIN_APPEARANCE_CONTRAST);
  const appearanceContrastSliderStyle = {
    "--settings-slider-progress": `${appearanceContrastRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - appearanceContrastRatio}rem`,
  } as CSSProperties;
  const panelAnimationDurationRatio =
    (settings.panelAnimationDurationMs - MIN_PANEL_ANIMATION_DURATION_MS) /
    (MAX_PANEL_ANIMATION_DURATION_MS - MIN_PANEL_ANIMATION_DURATION_MS);
  const panelAnimationDurationSliderStyle = {
    "--settings-slider-progress": `${panelAnimationDurationRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - panelAnimationDurationRatio}rem`,
  } as CSSProperties;

  return (
    <SettingsPageContainer>
      <SettingsSection id="appearance" title={gt`Colors & themes`} variant="plain" hideTitle>
        <div id={searchableSetting("theme").id}>
          <ThemeLibrary
            appearanceMode={appearanceMode}
            customThemes={customThemes}
            initialAppearance={resolvedTheme}
            refreshTheme={refreshTheme}
            isImportOpen={isImportThemeOpen}
            setAppearanceMode={setAppearanceMode}
            setTheme={setTheme}
            setThemeHalf={setThemeHalf}
            theme={theme}
            themeHalves={themeHalves}
            onImportOpenChange={setIsImportThemeOpen}
          />
        </div>
      </SettingsSection>

      <SettingsSection id="appearance-interface" title={gt`Interface`}>
        <SettingsRow
          {...searchableSetting("setting-appearance-contrast")}
          details={gt`Tune interface color and border strength.`}
          resetAction={
            settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast ? (
              <SettingResetButton
                ariaLabel={gt`Reset contrast to default`}
                onClick={() =>
                  updateSettings({
                    appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="appearance-contrast"
              >
                {settings.appearanceContrast}%
              </output>
              <input
                aria-label={gt`Contrast`}
                className="settings-slider min-w-0 flex-1"
                id="appearance-contrast"
                max={MAX_APPEARANCE_CONTRAST}
                min={MIN_APPEARANCE_CONTRAST}
                onChange={(event) => {
                  const appearanceContrast = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(appearanceContrast) &&
                    appearanceContrast >= MIN_APPEARANCE_CONTRAST &&
                    appearanceContrast <= MAX_APPEARANCE_CONTRAST
                  ) {
                    updateSettings({ appearanceContrast });
                  }
                }}
                step={5}
                style={appearanceContrastSliderStyle}
                type="range"
                value={settings.appearanceContrast}
              />
            </div>
          }
        />

        <SettingsRow
          {...searchableSetting("setting-glass-opacity")}
          details={gt`Make panels, menus, dialogs, and the composer more solid. 100% is fully opaque.`}
          resetAction={
            settings.glassOpacity !== DEFAULT_UNIFIED_SETTINGS.glassOpacity ? (
              <SettingResetButton
                ariaLabel={gt`Reset glass opacity to default`}
                onClick={() =>
                  updateSettings({ glassOpacity: DEFAULT_UNIFIED_SETTINGS.glassOpacity })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="glass-opacity"
              >
                {settings.glassOpacity}%
              </output>
              <input
                aria-label={gt`Glass opacity`}
                className="settings-slider min-w-0 flex-1"
                id="glass-opacity"
                max={MAX_GLASS_OPACITY}
                min={MIN_GLASS_OPACITY}
                onChange={(event) => {
                  const glassOpacity = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(glassOpacity) &&
                    glassOpacity >= MIN_GLASS_OPACITY &&
                    glassOpacity <= MAX_GLASS_OPACITY
                  ) {
                    updateSettings({ glassOpacity });
                  }
                }}
                step={5}
                style={glassOpacitySliderStyle}
                type="range"
                value={settings.glassOpacity}
              />
            </div>
          }
        />

        <SettingsRow
          {...searchableSetting("frosted-workspace")}
          details={gt`Cool frosted glass on workspace panels; 100% stays fully opaque.`}
          mobileInlineControl
          resetAction={
            settings.frostedWorkspace !== DEFAULT_UNIFIED_SETTINGS.frostedWorkspace ? (
              <SettingResetButton
                ariaLabel={gt`Reset frosted workspace to default`}
                onClick={() =>
                  updateSettings({ frostedWorkspace: DEFAULT_UNIFIED_SETTINGS.frostedWorkspace })
                }
              />
            ) : null
          }
          control={
            <div className="flex items-center gap-3">
              <FrostedWorkspacePreview enabled={settings.frostedWorkspace} />
              <Switch
                checked={settings.frostedWorkspace}
                onCheckedChange={(checked) =>
                  updateSettings({ frostedWorkspace: Boolean(checked) })
                }
                aria-label={gt`Frosted workspace`}
              />
            </div>
          }
        />

        <SettingsRow
          {...searchableSetting("dusk-landscape")}
          details={gt`Dotted blue moon landscape for Code home and new threads. Works with glass.`}
          mobileInlineControl
          resetAction={
            settings.duskLandscape !== DEFAULT_UNIFIED_SETTINGS.duskLandscape ? (
              <SettingResetButton
                ariaLabel={gt`Reset dusk landscape to default`}
                onClick={() =>
                  updateSettings({ duskLandscape: DEFAULT_UNIFIED_SETTINGS.duskLandscape })
                }
              />
            ) : null
          }
          control={
            <div className="flex items-center gap-3">
              <DuskLandscapePreview enabled={settings.duskLandscape} />
              <Switch
                checked={settings.duskLandscape}
                onCheckedChange={(checked) => updateSettings({ duskLandscape: Boolean(checked) })}
                aria-label={gt`Dusk landscape`}
                data-dusk-setting=""
              />
            </div>
          }
        />

        <SettingsRow
          {...searchableSetting("chat-width")}
          details={gt`Applies on large screens.`}
          resetAction={
            settings.chatWidth !== DEFAULT_UNIFIED_SETTINGS.chatWidth ? (
              <SettingResetButton
                ariaLabel={gt`Reset chat width to default`}
                onClick={() => updateSettings({ chatWidth: DEFAULT_UNIFIED_SETTINGS.chatWidth })}
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.chatWidth}
                onValueChange={(value) => {
                  if (value === "comfortable" || value === "wide" || value === "full")
                    updateSettings({ chatWidth: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Chat width`}>
                  <SelectValue>{m(CHAT_WIDTH_LABELS[settings.chatWidth])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="comfortable">{gt`Comfortable (default)`}</SelectItem>
                  <SelectItem value="wide">{m(CHAT_WIDTH_LABELS.wide)}</SelectItem>
                  <SelectItem value="full">{m(CHAT_WIDTH_LABELS.full)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("html-preview-width")}
          details={gt`Previews can extend beyond centered messages.`}
          resetAction={
            settings.htmlPreviewWidth !== DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth ? (
              <SettingResetButton
                ariaLabel={gt`Reset HTML preview width to default`}
                onClick={() =>
                  updateSettings({ htmlPreviewWidth: DEFAULT_UNIFIED_SETTINGS.htmlPreviewWidth })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.htmlPreviewWidth}
                onValueChange={(value) => {
                  if (value === "chat" || value === "wide" || value === "full")
                    updateSettings({ htmlPreviewWidth: value });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full min-w-0"
                  aria-label={gt`HTML preview width`}
                >
                  <SelectValue>
                    {m(HTML_PREVIEW_WIDTH_LABELS[settings.htmlPreviewWidth])}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="chat">{gt`Match chat (default)`}</SelectItem>
                  <SelectItem value="wide">{m(HTML_PREVIEW_WIDTH_LABELS.wide)}</SelectItem>
                  <SelectItem value="full">{m(HTML_PREVIEW_WIDTH_LABELS.full)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <ThreadDetailsItemsRow />
        <SidebarRowLayoutRow />
        <SettingsRow
          {...searchableSetting("effort-display")}
          resetAction={
            settings.effortDisplay !== DEFAULT_UNIFIED_SETTINGS.effortDisplay ? (
              <SettingResetButton
                ariaLabel={gt`Reset effort display to default`}
                onClick={() =>
                  updateSettings({ effortDisplay: DEFAULT_UNIFIED_SETTINGS.effortDisplay })
                }
              />
            ) : null
          }
          control={
            <div className="w-full sm:w-40">
              <Select
                value={settings.effortDisplay}
                onValueChange={(value) => {
                  if (value === "bars" || value === "label")
                    updateSettings({ effortDisplay: value });
                }}
              >
                <SelectTrigger size="sm" className="w-full min-w-0" aria-label={gt`Effort display`}>
                  <SelectValue>{m(EFFORT_DISPLAY_LABELS[settings.effortDisplay])}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="label">{gt`Word (default)`}</SelectItem>
                  <SelectItem value="bars">{m(EFFORT_DISPLAY_LABELS.bars)}</SelectItem>
                </SelectPopup>
              </Select>
            </div>
          }
        />
        <SettingsRow
          {...searchableSetting("math-rendering")}
          details={
            <>
              <span className="block">{gt`Typeset LaTeX math in messages and Markdown previews.`}</span>
              <span className="mt-2 block">
                {gt`Inline math such as $x^2$ and display math such as \\[x^2\\] are typeset. The composer keeps TeX source editable.`}
              </span>
            </>
          }
          mobileInlineControl
          resetAction={
            settings.mathRenderingEnabled !== DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled ? (
              <SettingResetButton
                ariaLabel={gt`Reset math rendering to default`}
                onClick={() =>
                  updateSettings({
                    mathRenderingEnabled: DEFAULT_UNIFIED_SETTINGS.mathRenderingEnabled,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.mathRenderingEnabled}
              onCheckedChange={(checked) =>
                updateSettings({ mathRenderingEnabled: Boolean(checked) })
              }
              aria-label={gt`Render math`}
            />
          }
        />
        <SettingsRow
          {...searchableSetting("timeline-minimap")}
          details={gt`Show the turn navigation rail on the right edge of threads. Turn off for a cleaner minimal layout.`}
          mobileInlineControl
          resetAction={
            settings.showTimelineMinimap !== DEFAULT_UNIFIED_SETTINGS.showTimelineMinimap ? (
              <SettingResetButton
                ariaLabel={gt`Reset conversation minimap to default`}
                onClick={() =>
                  updateSettings({
                    showTimelineMinimap: DEFAULT_UNIFIED_SETTINGS.showTimelineMinimap,
                  })
                }
              />
            ) : null
          }
          control={
            <Switch
              checked={settings.showTimelineMinimap}
              onCheckedChange={(checked) =>
                updateSettings({ showTimelineMinimap: Boolean(checked) })
              }
              aria-label={gt`Conversation minimap`}
            />
          }
        />
        <AdvancedSettings
          targetIds={[
            searchableSetting("panel-animations").id,
            searchableSetting("environment-identification").id,
            // Environment identification's search result lands on this section.
            "appearance-interface",
            searchableSetting("composer-context").id,
          ]}
        >
          <SettingsRow
            {...searchableSetting("panel-animations")}
            control={
              <div className="grid w-full grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 sm:w-auto sm:grid-cols-[7rem_13rem] sm:gap-4">
                <PanelAnimationsPreview durationMs={settings.panelAnimationDurationMs} />
                <div className="flex w-full items-center gap-3">
                  <output
                    className="min-w-16 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                    htmlFor="panel-animation-duration"
                  >
                    {settings.panelAnimationDurationMs} ms
                  </output>
                  <input
                    aria-label={gt`Panel animation duration`}
                    className="settings-slider min-w-0 flex-1"
                    id="panel-animation-duration"
                    max={MAX_PANEL_ANIMATION_DURATION_MS}
                    min={MIN_PANEL_ANIMATION_DURATION_MS}
                    onChange={(event) => {
                      const panelAnimationDurationMs = Number(event.currentTarget.value);
                      if (
                        Number.isInteger(panelAnimationDurationMs) &&
                        panelAnimationDurationMs >= MIN_PANEL_ANIMATION_DURATION_MS &&
                        panelAnimationDurationMs <= MAX_PANEL_ANIMATION_DURATION_MS
                      ) {
                        updateSettings({ panelAnimationDurationMs });
                      }
                    }}
                    step={25}
                    style={panelAnimationDurationSliderStyle}
                    type="range"
                    value={settings.panelAnimationDurationMs}
                  />
                </div>
              </div>
            }
            resetAction={
              settings.panelAnimationDurationMs !==
              DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs ? (
                <SettingResetButton
                  ariaLabel={gt`Reset panel animations to default`}
                  onClick={() =>
                    updateSettings({
                      panelAnimationDurationMs: DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs,
                    })
                  }
                />
              ) : null
            }
          />
          <SettingsRow
            {...searchableSetting("environment-identification")}
            description={environmentIdentificationDescription}
            details={gt`Stego halftone follows this build; fixed Dev or Nightly artwork stays pinned. The version pill appears only on Dev and Nightly, and None hides the marker.`}
            resetAction={
              settings.environmentIdentificationMode !== DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE ? (
                <SettingResetButton
                  ariaLabel={gt`Reset environment identification to default`}
                  onClick={() =>
                    updateSettings({
                      environmentIdentificationMode: DEFAULT_ENVIRONMENT_IDENTIFICATION_MODE,
                    })
                  }
                />
              ) : null
            }
            control={
              <Select
                value={settings.environmentIdentificationMode}
                onValueChange={(value) => {
                  const option = ENVIRONMENT_IDENTIFICATION_OPTIONS.find(
                    ([optionValue]) => optionValue === value,
                  );
                  if (option) updateSettings({ environmentIdentificationMode: option[0] });
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="w-full sm:w-40"
                  aria-label={gt`Environment identification`}
                >
                  <SelectValue>{environmentIdentificationLabel}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  {ENVIRONMENT_IDENTIFICATION_OPTIONS.map(([value, label]) => (
                    <SelectItem hideIndicator key={value} value={value}>
                      {m(label)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            {...searchableSetting("composer-context")}
            details={gt`Keep branch and worktree controls visible in active threads.`}
            mobileInlineControl
            resetAction={
              settings.persistComposerContextStrip !==
              DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip ? (
                <SettingResetButton
                  ariaLabel={gt`Reset composer context to default`}
                  onClick={() =>
                    updateSettings({
                      persistComposerContextStrip:
                        DEFAULT_UNIFIED_SETTINGS.persistComposerContextStrip,
                    })
                  }
                />
              ) : null
            }
            control={
              <Switch
                checked={settings.persistComposerContextStrip}
                onCheckedChange={(checked) =>
                  updateSettings({ persistComposerContextStrip: Boolean(checked) })
                }
                aria-label={gt`Keep composer context visible in active threads`}
              />
            }
          />
        </AdvancedSettings>
      </SettingsSection>

      <TypographySection />
    </SettingsPageContainer>
  );
}
