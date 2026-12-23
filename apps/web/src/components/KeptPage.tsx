import {
  useMatches,
  useRouter,
  useSearch,
  type RegisteredRouter,
  type RouteById,
} from "@tanstack/react-router";
import { createContext, use, useState } from "react";

import { BackgroundThreadContext } from "./chat/backgroundThread";

/** Pages that stay as they were while a modal opens over them. A thread does so by itself. */
const KEPT_PAGE_IDS = [
  "/_chat/",
  "/_chat/bots",
  "/_chat/issues",
  "/_chat/pull-requests",
  "/_chat/workflows",
] as const;

type KeptPageId = (typeof KEPT_PAGE_IDS)[number];

interface KeptPage {
  readonly routeId: KeptPageId;
  readonly search: unknown;
}

const isKeptPageId = (routeId: string): routeId is KeptPageId =>
  KEPT_PAGE_IDS.some((id) => id === routeId);

/** The route's own page or, while a modal is open, the one it opened over. */
export function useKeptPage(modalOpen: boolean): KeptPage | null {
  // Matches, not location, so the page changes in the commit that renders its route.
  const routeId = useMatches({
    select: (matches) => matches.map((match) => match.routeId).find(isKeptPageId) ?? null,
  });
  const search = useMatches({
    select: (matches) => matches.find((match) => isKeptPageId(match.routeId))?.search,
  });
  const [kept, setKept] = useState<KeptPage | null>(null);
  if (modalOpen) return kept;
  if (routeId === null) {
    if (kept !== null) setKept(null);
    return null;
  }
  if (kept?.routeId === routeId && kept.search === search) return kept;
  const next = { routeId, search };
  setKept(next);
  return next;
}

const KeptSearchContext = createContext<unknown>(undefined);

type KeptSearch<TId extends KeptPageId> = RouteById<
  RegisteredRouter["routeTree"],
  TId
>["types"]["fullSearchSchema"];

/** A kept page's search. Under a modal its route is gone, and it still shows what it last had. */
export function useKeptPageSearch<const TId extends KeptPageId>(from: TId): KeptSearch<TId> {
  const live: unknown = useSearch({ from, shouldThrow: false });
  return (live ?? use(KeptSearchContext)) as KeptSearch<TId>;
}

/**
 * Rendered by the `_chat` layout in place of its outlet: an element only survives a route swap
 * when the same parent renders it. `background` leaves it in place under a modal, inert.
 */
export function KeptPageView({
  page,
  background,
}: {
  readonly page: KeptPage;
  readonly background: boolean;
}) {
  const router = useRouter();
  const Page = router.routesById[page.routeId].options.component;
  return (
    <div className="contents" inert={background}>
      <BackgroundThreadContext value={background}>
        <KeptSearchContext value={page.search}>{Page ? <Page /> : null}</KeptSearchContext>
      </BackgroundThreadContext>
    </div>
  );
}
