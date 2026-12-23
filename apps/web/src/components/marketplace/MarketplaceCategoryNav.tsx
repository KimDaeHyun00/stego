import { useMessages } from "gt-react";

import { SegmentedTabs } from "../Segmented";
import {
  MARKETPLACE_CATEGORIES,
  MARKETPLACE_CATEGORY_LABELS,
  type MarketplaceCategory,
} from "./marketplaceData";

/** The four lists. While a search is on, each count says how much of it that list holds. */
export function MarketplaceCategoryNav({
  ariaLabel,
  idPrefix,
  category,
  counts,
  countingSkills = false,
  onChange,
}: {
  readonly ariaLabel: string;
  readonly idPrefix: string;
  readonly category: MarketplaceCategory;
  readonly counts: Record<MarketplaceCategory, number | null>;
  /** Some agents have not said yet what they can do. */
  readonly countingSkills?: boolean;
  readonly onChange: (category: MarketplaceCategory) => void;
}) {
  const m = useMessages();
  return (
    <SegmentedTabs
      label={ariaLabel}
      idPrefix={idPrefix}
      value={category}
      onChange={onChange}
      className="w-full @min-[40rem]/marketplace:w-auto @min-[40rem]/marketplace:self-start"
      tabs={MARKETPLACE_CATEGORIES.map((value) => ({
        value,
        label: m(MARKETPLACE_CATEGORY_LABELS[value]),
        count: counts[value] ?? 0,
        counting: value === "skills" && countingSkills,
      }))}
    />
  );
}
