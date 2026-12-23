import { useGT } from "gt-react";
import { XIcon } from "lucide-react";

import { Button } from "../ui/button";
import { SidebarSearchField } from "../ui/sidebar";

/** The search field above a bot mode list. */
export function BotSidebarSearch({
  value,
  onChange,
  label,
  clearLabel,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
  readonly clearLabel: string;
}) {
  const gt = useGT();
  return (
    <SidebarSearchField
      type="search"
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      placeholder={gt({ context: "search field placeholder" })`Search`}
      aria-label={label}
    >
      {value === "" ? null : (
        <Button
          type="button"
          size="icon-micro"
          variant="ghost-muted"
          className="shrink-0"
          aria-label={clearLabel}
          onClick={() => onChange("")}
        >
          <XIcon className="size-3" />
        </Button>
      )}
    </SidebarSearchField>
  );
}
