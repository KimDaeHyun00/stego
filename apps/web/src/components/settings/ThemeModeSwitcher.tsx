import { useGT } from "gt-react";
import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react";

import type { ThemeAppearance, ThemeColors } from "../../themePalette";
import { ChoiceCard, ChoiceCardMark } from "../ui/choice-card";
import { ThemeWireframe } from "./ThemeWireframe";

export type ThemeMode = ThemeAppearance | "system";

export function ThemeModeSwitcher({
  value,
  onChange,
  lightColors,
  darkColors,
}: {
  value: ThemeMode;
  onChange: (mode: ThemeMode) => void;
  lightColors: ThemeColors;
  darkColors: ThemeColors;
}) {
  const gt = useGT();
  const modes = [
    {
      mode: "system" as const,
      label: gt`System`,
      ariaLabel: gt`Follow the system appearance`,
      icon: MonitorIcon,
      panes: [{ colors: lightColors }, { colors: darkColors }],
    },
    {
      mode: "light" as const,
      label: gt`Light`,
      ariaLabel: gt`Use light mode`,
      icon: SunIcon,
      panes: [{ colors: lightColors }],
    },
    {
      mode: "dark" as const,
      label: gt`Dark`,
      ariaLabel: gt`Use dark mode`,
      icon: MoonIcon,
      panes: [{ colors: darkColors }],
    },
  ];

  return (
    <div aria-label={gt`Appearance mode`} className="grid w-full grid-cols-3 gap-2" role="group">
      {modes.map(({ mode, label, ariaLabel, icon: Icon, panes }) => {
        const isActive = value === mode;
        return (
          <ChoiceCard
            aria-label={ariaLabel}
            aria-pressed={isActive}
            key={mode}
            layout="tile"
            onClick={() => onChange(mode)}
          >
            <ThemeWireframe className="h-14 sm:h-16" panes={panes} />
            <span className="flex w-full min-w-0 items-center gap-1.5 px-0.5 text-xs font-medium">
              <Icon aria-hidden className="size-3.5 shrink-0 text-icon-muted" />
              <span className="min-w-0 flex-1 truncate text-start">{label}</span>
              <ChoiceCardMark />
            </span>
          </ChoiceCard>
        );
      })}
    </div>
  );
}
