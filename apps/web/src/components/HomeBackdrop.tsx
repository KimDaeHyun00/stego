import { homeBackdropOf } from "@stego-dev/contracts/settings";
import { useState, type ReactNode } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { DuskLandscape } from "./DuskLandscape";
import { Horizon } from "./Horizon";
import { StegoFigure } from "./StegoFigure";

/**
 * Behind a start page that fills its pane, as picked in the appearance settings. A page that turns into
 * something else keeps it and says when it is no longer `shown`, so it fades instead of being gone.
 */
export function HomeBackdrop({
  shown = true,
  busy = false,
}: {
  readonly shown?: boolean;
  /** Something is loading, and Stego shows it. */
  readonly busy?: boolean;
}) {
  const backdrop = useClientSettings(homeBackdropOf);
  // Most chats never were a start page, and the picture is not drawn for them.
  const [needed, setNeeded] = useState(shown);
  if (shown && !needed) setNeeded(true);
  if (!needed || backdrop === "none") return null;
  return (
    <div
      data-home-backdrop={backdrop}
      className={cn(
        "pointer-events-none absolute inset-0 transition-[opacity,display] transition-discrete duration-400 ease-out motion-reduce:transition-none",
        !shown && "hidden opacity-0",
      )}
    >
      {backdrop === "landscape" ? (
        <DuskLandscape />
      ) : (
        <Horizon y="86%">
          <StegoFigure busy={busy} />
        </Horizon>
      )}
    </div>
  );
}

/**
 * Behind a start page that goes on below: its parent stands on the horizon, and what follows reads
 * on plain ground. Behind a picture of a team the edge peaks at `y`. The landscape has no ground to
 * read on, so it stays away.
 */
export function HomeHorizon({
  children,
  ...horizon
}: {
  readonly underfoot?: string;
  readonly y?: string;
  /** Who stands there only because there is a horizon. */
  readonly children?: ReactNode;
}) {
  return useClientSettings(homeBackdropOf) === "horizon" ? (
    <>
      <Horizon {...horizon} className="-z-10" />
      {children}
    </>
  ) : null;
}
