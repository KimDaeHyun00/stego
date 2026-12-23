import { useGT } from "gt-react";

type SidebarNavigationArea =
  | "code"
  | "bots"
  | "tasks"
  | "routines"
  | "usage"
  | "marketplace"
  | "settings";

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
