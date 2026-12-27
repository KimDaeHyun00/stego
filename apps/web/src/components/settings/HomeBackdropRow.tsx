import { type HomeBackdrop, homeBackdropOf } from "@stego-dev/contracts/settings";
import { msg, useGT, useMessages, type Msg } from "gt-react";
import type { ReactNode } from "react";

import { DuskLandscape } from "../DuskLandscape";
import { Horizon } from "../Horizon";
import { RadioCard, RadioCards } from "../ui/choice-card";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const DEFAULT_HOME_BACKDROP: HomeBackdrop = "horizon";

const HOME_BACKDROPS: ReadonlyArray<{
  readonly value: HomeBackdrop;
  readonly label: string | Msg;
  readonly picture: ReactNode;
}> = [
  {
    value: "horizon",
    label: msg({ context: "home background" })`Horizon`,
    picture: <Horizon y="74%" />,
  },
  {
    value: "landscape",
    label: msg({ context: "home background" })`Landscape`,
    picture: <DuskLandscape />,
  },
  { value: "none", label: msg({ context: "home background" })`None`, picture: null },
];

/** The start screen a quarter of its size: what stands behind it, and the prompt box. */
function HomePicture({ children }: { readonly children: ReactNode }) {
  return (
    <span
      aria-hidden
      className="relative block h-13 w-full overflow-hidden rounded-lg border border-foreground/10 bg-background"
    >
      <span className="absolute top-0 left-0 block h-[400%] w-[400%] origin-top-left scale-25">
        {children}
      </span>
      <span className="glass-field absolute top-4.5 left-1/2 h-2.5 w-3/5 -translate-x-1/2 rounded-full border" />
    </span>
  );
}

export function HomeBackdropRow() {
  const gt = useGT();
  const resolve = useMessages();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const backdrop = homeBackdropOf(settings);

  return (
    <SettingsRow
      {...searchableSetting("home-background")}
      details={gt`Behind the start screens of code and bots, the org chart, and swarms.`}
      resetAction={
        backdrop === DEFAULT_HOME_BACKDROP ? null : (
          <SettingResetButton
            ariaLabel={gt`Reset home background to default`}
            onClick={() => updateSettings({ homeBackdrop: DEFAULT_HOME_BACKDROP })}
          />
        )
      }
      control={
        <RadioCards
          aria-label={gt`Home background`}
          className="w-full grid-cols-3 sm:w-80"
          value={backdrop}
          onValueChange={(value) => updateSettings({ homeBackdrop: value as HomeBackdrop })}
        >
          {HOME_BACKDROPS.map(({ value, label, picture }) => (
            <RadioCard key={value} value={value} layout="tile">
              <HomePicture>{picture}</HomePicture>
              <span className="text-xs leading-4">{resolve(label)}</span>
            </RadioCard>
          ))}
        </RadioCards>
      }
    />
  );
}
