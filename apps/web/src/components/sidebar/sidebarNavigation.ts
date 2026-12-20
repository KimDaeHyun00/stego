import { useGT } from "gt-react";

export type SidebarNavigationArea =
  | "code"
  | "bots"
  | "tasks"
  | "routines"
  | "usage"
  | "marketplace"
  | "settings";

export function sidebarNavigationAreaForPathname(pathname: string): SidebarNavigationArea {
  if (pathname === "/bots") return "bots";
  if (pathname === "/usage") return "usage";
  if (pathname === "/marketplace") return "marketplace";
  if (pathname === "/settings" || pathname.startsWith("/settings/")) return "settings";
  return "code";
}

export function useSidebarNavigationLabels(): Readonly<Record<SidebarNavigationArea, string>> {
  const gt = useGT();
  return {
    code: gt({ context: "sidebar mode" })`Code`,
    bots: gt({ context: "sidebar mode" })`Bots`,
    tasks: gt`Tasks`,
    routines: gt`Routines`,
    usage: gt`Usage`,
    marketplace: gt`Marketplace`,
    settings: gt`Settings`,
  };
}
