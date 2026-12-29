import type { EnvironmentId, ProjectId, WorkSurface } from "@stego-dev/contracts";
import { activeWorkRules } from "@stego-dev/shared/workRules";
import { useNavigate } from "@tanstack/react-router";
import { T, part, plural, useGT } from "gt-react";
import { BookmarkCheckIcon } from "lucide-react";

import { MenuItem, MenuItemDetail } from "../ui/menu";
import { useWorkRules } from "./useWorkRules";

export interface WorkRulesPlace {
  readonly surface: WorkSurface;
  readonly projectId: ProjectId | null;
}

/** The "+" menu's row for the rules every message here carries. There is none without a rule. */
export function WorkRulesMenuItem({
  environmentId,
  surface,
  projectId,
}: WorkRulesPlace & { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const navigate = useNavigate();
  const { data } = useWorkRules(environmentId);
  const count = activeWorkRules(data?.rules ?? [], { surface, projectId }).length;
  if (count === 0) return null;
  return (
    <MenuItem
      onClick={() =>
        void navigate({ to: "/settings/work-rules", search: { machine: environmentId } })
      }
    >
      <BookmarkCheckIcon aria-hidden />
      <T>Work rules</T>
      <MenuItemDetail>
        {gt`${plural(
          { count },
          { one: part`${{ count }} in use here`, other: part`${{ count }} in use here` },
        )}`}
      </MenuItemDetail>
    </MenuItem>
  );
}
