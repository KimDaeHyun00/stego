import type { MarketplaceCategory } from "./marketplaceData";

export interface MarketplaceSearch {
  /** The list in view. Apps when left out. */
  readonly tab: Exclude<MarketplaceCategory, "apps"> | undefined;
  /** The entry open in place of its list. */
  readonly item: string | undefined;
}

// Every key is an own key, even when undefined: the router lays these over the parent route's
// unvalidated search, where a key left out would keep its raw value.
export const marketplaceSearchFromUrl = (raw: Record<string, unknown>): MarketplaceSearch => ({
  tab:
    raw.tab === "agents" || raw.tab === "skills" || raw.tab === "installed" ? raw.tab : undefined,
  item: typeof raw.item === "string" && raw.item !== "" ? raw.item : undefined,
});
