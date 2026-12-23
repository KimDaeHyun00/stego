import { createFileRoute } from "@tanstack/react-router";

import { MarketplacePage } from "../components/marketplace/MarketplacePage";
import { marketplaceSearchFromUrl } from "../components/marketplace/marketplaceSearch.logic";

export const Route = createFileRoute("/_chat/marketplace")({
  validateSearch: marketplaceSearchFromUrl,
  component: MarketplacePage,
});
