import { useMessages } from "gt-react";
import {
  BotIcon,
  LayoutGridIcon,
  PackageCheckIcon,
  PuzzleIcon,
  type LucideIcon,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  MARKETPLACE_CATEGORIES,
  MARKETPLACE_CATEGORY_LABELS,
  type MarketplaceCategory,
} from "./marketplaceData";

const CATEGORY_ICONS: Record<MarketplaceCategory, LucideIcon> = {
  apps: LayoutGridIcon,
  agents: BotIcon,
  skills: PuzzleIcon,
  installed: PackageCheckIcon,
};

export function MarketplaceCategoryNav({
  ariaLabel,
  category,
  counts,
  onChange,
}: {
  readonly ariaLabel: string;
  readonly category: MarketplaceCategory;
  readonly counts: Record<MarketplaceCategory, number | null>;
  readonly onChange: (category: MarketplaceCategory) => void;
}) {
  const m = useMessages();
  return (
    <nav
      aria-label={ariaLabel}
      className="grid grid-cols-2 gap-1.5 @min-[48rem]/marketplace:sticky @min-[48rem]/marketplace:top-4 @min-[48rem]/marketplace:w-48 @min-[48rem]/marketplace:flex-none @min-[48rem]/marketplace:grid-cols-1 @min-[48rem]/marketplace:self-start"
    >
      {MARKETPLACE_CATEGORIES.map((categoryId) => {
        const Icon = CATEGORY_ICONS[categoryId];
        const active = category === categoryId;
        const count = counts[categoryId];
        return (
          <Button
            key={categoryId}
            variant={active ? "secondary" : "ghost-muted"}
            size="sm"
            aria-current={active ? "page" : undefined}
            className="h-11 min-w-0 justify-start @min-[48rem]/marketplace:h-9 @min-[48rem]/marketplace:w-full"
            onClick={() => onChange(categoryId)}
          >
            <Icon aria-hidden />
            <span className="min-w-0 flex-1 truncate text-left">
              {m(MARKETPLACE_CATEGORY_LABELS[categoryId])}
            </span>
            {count === null ? null : (
              <span className="hidden @min-[48rem]/marketplace:inline-flex">
                <Badge variant={active ? "default" : "outline"} size="sm">
                  {count}
                </Badge>
              </span>
            )}
          </Button>
        );
      })}
    </nav>
  );
}
