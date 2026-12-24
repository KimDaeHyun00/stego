import { useGT } from "gt-react";
import { SlidersHorizontalIcon } from "lucide-react";

import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { Button } from "../ui/button";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** How the thread list is laid out, next to its name. Adapted from Orca's ThreadDisplayMenu (MIT). */
export function SidebarViewMenu() {
  const gt = useGT();
  const grouped = useClientSettings((settings) => settings.sidebarGroupByProject);
  const twoLines = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const label = gt`Sidebar view`;
  return (
    <Menu>
      <SharedTooltipTrigger
        label={label}
        render={
          <MenuTrigger
            render={<Button variant="ghost-muted" size="icon-xs" aria-label={label} />}
          />
        }
      >
        <SlidersHorizontalIcon />
      </SharedTooltipTrigger>
      <MenuPopup align="end">
        <MenuCheckboxItem
          checked={grouped}
          onCheckedChange={(checked) =>
            void updateClientSettings({ sidebarGroupByProject: checked })
          }
        >
          {gt`Group by project`}
        </MenuCheckboxItem>
        <MenuCheckboxItem
          disabled={!grouped}
          checked={twoLines}
          onCheckedChange={(checked) =>
            void updateClientSettings({ boringSidebarMultilineRows: checked })
          }
        >
          {gt`Two-line rows`}
        </MenuCheckboxItem>
      </MenuPopup>
    </Menu>
  );
}
