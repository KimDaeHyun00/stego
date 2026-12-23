import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";

import type { MarketplaceCategory } from "./marketplaceData";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** An item was opened from its list, which is the entry before this one. */
    marketplaceListBefore?: true;
  }
}

/**
 * What the marketplace shows. The address holds it, so Back leaves an item for its list, and
 * coming back from Settings finds the same item open.
 */
export function useMarketplaceAddress() {
  const { tab, item } = useSearch({ from: "/_chat/marketplace" });
  const navigate = useNavigate();
  const router = useRouter();
  const category: MarketplaceCategory = tab ?? "apps";
  const showList = (next: MarketplaceCategory) =>
    void navigate({
      to: "/marketplace",
      search: { tab: next === "apps" ? undefined : next, item: undefined },
      replace: true,
    });
  return {
    category,
    item,
    showList,
    openItem: (next: string) =>
      void navigate({
        to: "/marketplace",
        search: { tab, item: next },
        state: { marketplaceListBefore: true },
      }),
    closeItem: () => {
      if (router.state.location.state.marketplaceListBefore) router.history.back();
      else showList(category);
    },
  };
}

export type MarketplaceAddress = ReturnType<typeof useMarketplaceAddress>;
