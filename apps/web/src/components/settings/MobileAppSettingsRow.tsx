import { T, useGT } from "gt-react";

import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const MOBILE_SETUP_GUIDE_URL =
  "https://github.com/KimDaeHyun00/stego/blob/main/docs/user/install.md#mobile-app";

export function MobileAppSettingsRow() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  return (
    <SettingsRow
      {...searchableSetting("mobile-app")}
      description={gt`Connect to your server from your phone or tablet. Official store releases are not published yet; build from source.`}
      control={
        <Button
          size="sm"
          variant="outline"
          render={<a href={MOBILE_SETUP_GUIDE_URL} target="_blank" rel="noreferrer noopener" />}
        >
          <T>Setup guide</T>
        </Button>
      }
    />
  );
}
