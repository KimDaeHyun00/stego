import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from "react";
import {
  ArchiveIcon,
  FlaskConicalIcon,
  BotIcon,
  PlugIcon,
  createLucideIcon,
  CalendarClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileDiffIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  InfoIcon,
  MessageSquareTextIcon,
  MessagesSquareIcon,
  PanelsTopLeftIcon,
  KeyboardIcon,
  KeyRoundIcon,
  MicIcon,
  PaletteIcon,
  SearchIcon,
  ServerIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SmartphoneIcon,
  UserCogIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { resolveEventKeys } from "@stego-dev/shared/keybindings";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";

import { cn } from "../../lib/utils";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { StegoHorizon } from "../StegoHorizon";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Kbd } from "../ui/kbd";
import { PickerRowContent } from "../ui/picker-row-content";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarInput,
} from "../ui/sidebar";
import { scrollToSettingsTarget } from "./settingsLayout";
import { useSettingsSectionPrefetch } from "./useSettingsSectionPrefetch";
import {
  searchSettings,
  revealSettingsSearchTarget,
  settingsNavGroups,
  SETTINGS_NAV_LABELS,
  SETTINGS_SECTION_LABELS,
  type SettingsPath,
  type SettingsSearchItem,
} from "./settingsSearch";
import {
  useAvailableSettingsSearchItems,
  useHasMcpGatewayEnvironment,
  useHasSecretProvidersEnvironment,
} from "./useAvailableSettingsSearchItems";
import { handleSettingsSectionKeyDown } from "./settingsSectionNavigation";
import { workspaceAreaProps } from "../../lib/workspaceFocus";

const SnapShotIcon = createLucideIcon("snap-shot", [
  [
    "path",
    {
      d: "M8 3H6a3 3 0 0 0-3 3v2M16 3h2a3 3 0 0 1 3 3v2M21 16v2a3 3 0 0 1-3 3h-2M8 21H6a3 3 0 0 1-3-3v-2",
      key: "capture-frame",
    },
  ],
  ["rect", { width: "10", height: "8", x: "7", y: "8", rx: "2", key: "window" }],
  ["circle", { cx: "12", cy: "12", r: "1.5", key: "lens" }],
]);

const StegoConnectSidebarSignIn = lazy(() =>
  import("../clerk/StegoConnectSidebarSignIn").then((module) => ({
    default: module.StegoConnectSidebarSignIn,
  })),
);
const StegoConnectSidebarAvatar = lazy(() =>
  import("../clerk/StegoConnectSidebarSignIn").then((module) => ({
    default: module.StegoConnectSidebarAvatar,
  })),
);

const SETTINGS_SECTION_ICONS: Readonly<
  Record<SettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/general": Settings2Icon,
  "/settings/diagnostics": WrenchIcon,
  "/settings/voice": MicIcon,
  "/settings/appearance": PaletteIcon,
  "/settings/chat": MessageSquareTextIcon,
  "/settings/diffs": FileDiffIcon,
  "/settings/projects": PanelsTopLeftIcon,
  "/settings/keybindings": KeyboardIcon,
  "/settings/snap-shot": SnapShotIcon,
  "/settings/accounts": UserCogIcon,
  "/settings/providers": BotIcon,
  "/settings/tools": PlugIcon,
  "/settings/threads": MessagesSquareIcon,
  "/settings/browser": GlobeIcon,
  "/settings/devices": SmartphoneIcon,
  "/settings/scheduled-tasks": CalendarClockIcon,
  "/settings/source-control": GitBranchIcon,
  "/settings/worktrees": FolderTreeIcon,
  "/settings/connections": ServerIcon,
  "/settings/access": ShieldCheckIcon,
  "/settings/secrets": KeyRoundIcon,
  "/settings/maintenance": WrenchIcon,
  "/settings/labs": FlaskConicalIcon,
  "/settings/about": InfoIcon,
  "/settings/archived": ArchiveIcon,
};

// Detail pages without a nav entry highlight the page that links to them.
const SETTINGS_DETAIL_PAGE_PARENTS: Readonly<Record<string, SettingsPath>> = {
  "/settings/diagnostics": "/settings/maintenance",
  "/settings/open-source-licenses": "/settings/about",
};

const ADVANCED_SETTINGS_PATHS: ReadonlySet<SettingsPath> = new Set([
  "/settings/maintenance",
  "/settings/labs",
  "/settings/about",
  "/settings/archived",
]);

function scrollResultIntoView(row: HTMLElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

function SettingsSectionIcon({ to, active = false }: { to: SettingsPath; active?: boolean }) {
  const Icon = SETTINGS_SECTION_ICONS[to];
  return (
    <Icon
      className={cn("size-4 shrink-0", active ? "text-primary" : "text-(--sidebar-icon-color)")}
    />
  );
}

function isAdvancedSettingsGroup(paths: ReadonlyArray<SettingsPath>) {
  return paths.length > 0 && paths.every((path) => ADVANCED_SETTINGS_PATHS.has(path));
}

function isActiveAdvancedSettingsPath(activePath: string) {
  for (const path of ADVANCED_SETTINGS_PATHS) {
    if (activePath === path || activePath.startsWith(`${path}/`)) return true;
  }
  return false;
}

export function SettingsSidebarNav({ pathname }: { pathname: string }) {
  const gt = useGT();
  const m = useMessages();
  const settingsSectionsLabel = gt`Settings sections`;
  const navArea = workspaceAreaProps("settings-nav", 0, settingsSectionsLabel);
  const navigate = useNavigate();
  const preloadSection = useSettingsSectionPrefetch();
  const currentHash = useLocation({ select: (location) => location.hash });
  const activePath = SETTINGS_DETAIL_PAGE_PARENTS[pathname] ?? pathname;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [narrowNavOpen, setNarrowNavOpen] = useState(false);
  const [advancedNavOpen, setAdvancedNavOpen] = useState<boolean | null>(null);
  const [activeResultIndex, setActiveResultIndex] = useState(0);
  const [scrollActiveResult, setScrollActiveResult] = useState(true);
  const isNarrow = useMediaQuery("max-md");
  const showDefaultHorizon = useEnvironmentIdentificationMode() === "artwork";
  const searchableItems = useAvailableSettingsSearchItems();
  const navGroups = settingsNavGroups(
    useHasSecretProvidersEnvironment(),
    useHasMcpGatewayEnvironment(),
  );
  const results = searchSettings(query, searchableItems, m);
  const advancedOpen = advancedNavOpen ?? isActiveAdvancedSettingsPath(activePath);
  const isSearching = query.trim().length > 0;
  const showNarrowSections = narrowNavOpen && !isSearching;
  const hasResults = results.length > 0;
  const maxResultIndex = Math.max(results.length - 1, 0);
  // Persist the clamp so a shrink-then-recover of results keeps the clamped highlight.
  if (activeResultIndex > maxResultIndex) {
    setScrollActiveResult(true);
    setActiveResultIndex(maxResultIndex);
  }

  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- window keydown listener for the find and slash search shortcuts
  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const eventKeys = resolveEventKeys(event);
      const isFindShortcut =
        eventKeys.has("f") && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey;
      // Shift is allowed only when the layout types "/" with it (German Shift+7); Shift on
      // the physical Slash key types "?" or "," instead.
      const isSlashShortcut =
        eventKeys.has("/") &&
        (event.key === "/" || !event.shiftKey) &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey;
      if (!isFindShortcut && !isSlashShortcut) return;

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((isSlashShortcut &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)) ||
          target.closest(
            '[role="dialog"]:not([data-app-modal]), [aria-modal="true"]:not([data-app-modal]), [data-slot$="popup"]:not([data-app-modal]), [data-context-menu="true"], [data-keybinding-capture]',
          ) !== null)
      ) {
        return;
      }

      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const handleSectionClick = (to: SettingsPath) => {
    setNarrowNavOpen(false);
    void navigate({
      to,
      hash: "",
      replace: true,
      hashScrollIntoView: false,
    });
  };

  const clearSearch = () => {
    setQuery("");
    setScrollActiveResult(true);
    setActiveResultIndex(0);
  };
  const clearSearchAndFocus = () => {
    clearSearch();
    searchInputRef.current?.focus();
  };
  const showAllNavigationEntries = () => {
    clearSearchAndFocus();
    setNarrowNavOpen(true);
  };
  const handleSearchResultClick = (item: SettingsSearchItem) => {
    clearSearch();
    setNarrowNavOpen(false);
    const targetId = item.targetId ?? item.id;
    revealSettingsSearchTarget(targetId);
    if (pathname === item.to && currentHash.replace(/^#/, "") === targetId) {
      scrollToSettingsTarget(targetId);
      return;
    }
    void navigate({
      to: item.to,
      hash: targetId,
      replace: true,
      hashScrollIntoView: false,
      state: { settingsTargetHighlight: true },
    });
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && (query || event.repeat)) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      return;
    }
    if (event.key === "Escape" && isNarrow && narrowNavOpen) {
      event.preventDefault();
      event.stopPropagation();
      setNarrowNavOpen(false);
      return;
    }
    if (results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const next = (activeResultIndex + 1) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) preloadSection(result.to);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const next = (activeResultIndex - 1 + results.length) % results.length;
      setScrollActiveResult(true);
      setActiveResultIndex(next);
      const result = results[next];
      if (result) preloadSection(result.to);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const result = results[activeResultIndex];
      if (result) handleSearchResultClick(result);
    }
  };

  const searchControl = (
    <div
      className={cn(
        "flex h-8 items-center gap-2 rounded-lg border border-sidebar-border/80 bg-sidebar-control-surface px-2 text-sm text-sidebar-foreground focus-within:border-ring focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring/24",
        isNarrow && "h-10 min-w-0 flex-1",
      )}
    >
      <SearchIcon className="size-4 shrink-0 text-sidebar-muted-foreground/80" />
      {/* Native search inputs clear on Escape even during IME composition. */}
      <SidebarInput
        ref={searchInputRef}
        nativeInput
        type="text"
        value={query}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setScrollActiveResult(true);
          setActiveResultIndex(0);
        }}
        onKeyDown={handleSearchKeyDown}
        placeholder={gt`Search settings`}
        aria-label={gt`Search settings`}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={isSearching && hasResults}
        aria-controls={isSearching && hasResults ? "settings-search-results" : undefined}
        aria-activedescendant={
          isSearching && results[activeResultIndex]
            ? `settings-search-result-${results[activeResultIndex].id}`
            : undefined
        }
        className={cn(
          "min-w-0 flex-1 [&_[data-slot=input]]:min-h-8",
          isNarrow && "[&_[data-slot=input]]:min-h-10",
        )}
      />
      {isSearching ? (
        <Button
          type="button"
          size="icon-micro"
          variant="ghost-muted"
          className="shrink-0"
          aria-label={gt`Clear settings search`}
          onClick={clearSearchAndFocus}
        >
          <XIcon className="size-3" />
        </Button>
      ) : (
        <Kbd className="pointer-coarse:hidden">/</Kbd>
      )}
    </div>
  );

  const searchResults = isSearching ? (
    results.length === 0 ? (
      <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
        <p role="status" className="text-xs text-sidebar-muted-foreground">
          <T>No settings found</T>
        </p>
        <Button type="button" size="xs" variant="outline" onClick={showAllNavigationEntries}>
          {gt`Show all navigation entries`}
        </Button>
      </div>
    ) : (
      <SidebarMenu
        id="settings-search-results"
        role="listbox"
        aria-label={gt`Settings search results`}
      >
        {results.map((item, index) => (
          <SidebarMenuItem
            key={item.id}
            role="presentation"
            ref={
              scrollActiveResult && index === activeResultIndex ? scrollResultIntoView : undefined
            }
          >
            <SidebarMenuButton
              id={`settings-search-result-${item.id}`}
              role="option"
              aria-selected={index === activeResultIndex}
              tabIndex={-1}
              size="sm"
              isActive={index === activeResultIndex}
              className={cn("h-auto min-h-10", isNarrow && "min-h-11")}
              onMouseMove={() => {
                setScrollActiveResult(false);
                setActiveResultIndex(index);
              }}
              onPointerEnter={() => preloadSection(item.to)}
              onClick={() => handleSearchResultClick(item)}
            >
              <PickerRowContent
                icon={<SettingsSectionIcon to={item.to} active={index === activeResultIndex} />}
                title={
                  <span className="truncate text-sm font-medium text-sidebar-foreground">
                    {m(item.title)}
                  </span>
                }
                description={
                  <span className="truncate text-2xs text-sidebar-muted-foreground/75">
                    {m(SETTINGS_SECTION_LABELS[item.to])}
                  </span>
                }
              />
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    )
  ) : null;

  const renderSectionItem = (to: SettingsPath) => {
    const isActive = activePath === to || activePath.startsWith(`${to}/`);
    return (
      <SidebarMenuItem key={to}>
        <SidebarMenuButton
          data-settings-section={to}
          aria-current={isActive ? "page" : undefined}
          isActive={isActive}
          size={isNarrow ? "default" : "sm"}
          className={cn(isNarrow && "min-h-11")}
          onPointerEnter={() => preloadSection(to)}
          onFocus={() => preloadSection(to)}
          onClick={() => handleSectionClick(to)}
        >
          <span className="flex size-4 shrink-0 items-center justify-center">
            <SettingsSectionIcon to={to} active={isActive} />
          </span>
          <span className="min-w-0 flex-1 truncate">{m(SETTINGS_NAV_LABELS[to])}</span>
          {to === "/settings/accounts" ? (
            <span className="ms-auto shrink-0 rounded-full border border-sidebar-border/80 bg-sidebar-control-surface px-1.5 py-0.5 text-3xs font-medium leading-none text-sidebar-muted-foreground">
              <T>Optional</T>
            </span>
          ) : null}
        </SidebarMenuButton>
      </SidebarMenuItem>
    );
  };

  const navigationSections = (
    <div
      onKeyDown={handleSettingsSectionKeyDown}
      className={cn("flex flex-col", isNarrow ? "gap-1 px-1 pb-1" : "gap-2")}
    >
      {navGroups.map((group, index) => {
        const advanced = isAdvancedSettingsGroup(group.paths);
        const groupLabelId = `settings-nav-group-${index}`;
        const separated = index > 0;
        const staticGroup = (
          <div
            key={group.paths.join("|")}
            className={cn(
              "flex flex-col gap-1",
              separated && "border-t border-sidebar-border/70 pt-2",
            )}
          >
            {/* The heading stays outside the group it names so NVDA does not read the name twice. */}
            <h3
              id={groupLabelId}
              className={cn(
                "flex min-h-5 items-center px-2 text-2xs font-medium text-sidebar-muted-foreground/80",
                isNarrow && "px-2.5",
                group.headingHidden && "sr-only",
              )}
            >
              {m(group.heading)}
            </h3>
            <div role="group" aria-labelledby={groupLabelId}>
              <SidebarMenu>{group.paths.map(renderSectionItem)}</SidebarMenu>
            </div>
          </div>
        );
        if (!advanced) return staticGroup;
        return (
          <div
            key={group.paths.join("|")}
            className={cn("flex flex-col", separated && "border-t border-sidebar-border/70 pt-1")}
          >
            <Collapsible open={advancedOpen} onOpenChange={setAdvancedNavOpen}>
              <CollapsibleTrigger
                id={groupLabelId}
                className={cn(
                  "group flex min-h-8 w-full items-center gap-1.5 rounded-lg px-2 text-left text-2xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  isNarrow && "min-h-11 px-2.5 text-xs",
                )}
              >
                <ChevronRightIcon
                  aria-hidden
                  className="size-3.5 shrink-0 transition-transform duration-150 group-data-panel-open:rotate-90 motion-reduce:transition-none"
                />
                <T>Advanced</T>
              </CollapsibleTrigger>
              <CollapsiblePanel animate={false}>
                <div role="group" aria-labelledby={groupLabelId}>
                  <SidebarMenu>{group.paths.map(renderSectionItem)}</SidebarMenu>
                </div>
              </CollapsiblePanel>
            </Collapsible>
          </div>
        );
      })}
    </div>
  );

  if (isNarrow) {
    return (
      <nav
        {...navArea}
        role="navigation"
        className="flex shrink-0 flex-col border-b border-sidebar-border bg-sidebar text-sidebar-foreground"
      >
        <div className="flex min-h-12 items-center gap-2 px-2 py-1">
          {searchControl}
          <Button
            type="button"
            size="sm-touch"
            variant="ghost-muted"
            className="shrink-0"
            aria-expanded={showNarrowSections}
            aria-controls={showNarrowSections ? "settings-nav-narrow-sections" : undefined}
            onClick={() => setNarrowNavOpen((open) => !open)}
          >
            <span className="whitespace-nowrap">{settingsSectionsLabel}</span>
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-4 transition-transform duration-150 motion-reduce:transition-none",
                showNarrowSections && "rotate-180",
              )}
            />
          </Button>
        </div>
        {isSearching ? (
          <div className="max-h-[52svh] overflow-y-auto border-t border-sidebar-border/70 py-1">
            {searchResults}
          </div>
        ) : showNarrowSections ? (
          <div
            id="settings-nav-narrow-sections"
            className="max-h-[52svh] overflow-y-auto border-t border-sidebar-border/70 py-1"
          >
            {navigationSections}
          </div>
        ) : null}
      </nav>
    );
  }

  return (
    <nav
      {...navArea}
      role="navigation"
      className="flex w-60 shrink-0 flex-col border-e border-sidebar-border bg-sidebar text-sidebar-foreground"
    >
      {showDefaultHorizon ? (
        <div className="relative h-[52px] shrink-0 overflow-hidden border-b border-sidebar-border/70">
          <StegoHorizon variant="strip" />
        </div>
      ) : null}
      <SidebarContent className="overflow-x-hidden">
        <SidebarGroup>
          <div className="flex flex-col gap-2">
            {searchControl}
            {isSearching ? searchResults : navigationSections}
          </div>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <Suspense fallback={null}>
          <StegoConnectSidebarSignIn />
        </Suspense>
        <Suspense fallback={null}>
          <StegoConnectSidebarAvatar />
        </Suspense>
      </SidebarFooter>
    </nav>
  );
}
