import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotMessageSquareIcon, CodeXmlIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useNavigateToMainApp } from "./mainAppLocation";

export type AppMode = "code" | "bots";

/**
 * The app's two worlds: threads are conversations with coding agents in projects, bots are
 * named teammates with a queue. The switcher sits at the top of both sidebars so the worlds are
 * always one click apart; each world remembers its own place because the bots page and the main
 * app keep separate addresses.
 */
export function ModeSwitcher({ active }: { readonly active: AppMode }) {
  const gt = useGT();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();

  const option = (mode: AppMode, label: string, icon: React.ReactNode, onClick: () => void) => (
    <button
      key={mode}
      type="button"
      aria-current={active === mode ? "page" : undefined}
      // The active half is a no-op: clicking it must not yank a utility page back to a thread.
      onClick={active === mode ? undefined : onClick}
      className={cn(
        "flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium outline-hidden ring-ring transition-colors",
        "focus-visible:ring-2 focus-visible:ring-inset",
        active === mode
          ? "cursor-default bg-sidebar-row-selected text-sidebar-foreground shadow-xs"
          : "cursor-pointer text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
      )}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );

  return (
    <div
      role="group"
      aria-label={gt({ context: "sidebar mode switcher" })`App area`}
      className="mx-0.5 flex items-center gap-0.5 rounded-lg border border-sidebar-border/70 bg-sidebar-control-surface p-0.5"
    >
      {option(
        "code",
        gt({ context: "sidebar mode" })`Code`,
        <CodeXmlIcon aria-hidden className="size-3.5 shrink-0" />,
        () => navigateToMainApp(),
      )}
      {option(
        "bots",
        gt({ context: "sidebar mode" })`Bots`,
        <BotMessageSquareIcon aria-hidden className="size-3.5 shrink-0" />,
        () => void navigate({ to: "/bots" }),
      )}
    </div>
  );
}
