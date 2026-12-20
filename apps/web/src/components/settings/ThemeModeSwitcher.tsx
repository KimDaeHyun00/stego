import { useGT } from "gt-react";
import { CheckIcon, MonitorIcon, MoonIcon, SunIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import type { ThemeAppearance, ThemeColors } from "../../themePalette";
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
          <button
            aria-label={ariaLabel}
            aria-pressed={isActive}
            className={cn(
              "flex min-h-28 cursor-pointer flex-col rounded-lg border p-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              isActive
                ? "border-primary/55 bg-primary/6 ring-1 ring-inset ring-primary/45"
                : "border-border/70 bg-card/45 hover:bg-muted/35",
            )}
            key={mode}
            onClick={() => onChange(mode)}
            type="button"
          >
            <ThemeWireframe className="h-14 min-w-0 flex-1 sm:h-16" panes={panes} />
            <span className="mt-2 flex min-h-5 items-center justify-center gap-1.5 text-xs font-medium">
              <Icon
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0",
                  isActive ? "text-primary" : "text-muted-foreground",
                )}
              />
              <span
                className={cn("truncate", isActive ? "text-foreground" : "text-muted-foreground")}
              >
                {label}
              </span>
              {isActive ? (
                <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
