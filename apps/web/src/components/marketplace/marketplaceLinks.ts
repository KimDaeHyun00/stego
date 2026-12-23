import { thrownErrorMessage } from "@stego-dev/client-runtime/errors";
import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { toastManager } from "~/components/ui/toast";

export function openMarketplaceLink(url: string, resolve: MessageResolver): void {
  void readLocalApi()
    ?.shell.openExternal(url)
    .catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: resolve(msg("Could not open the link")),
        description: thrownErrorMessage(error, resolve) ?? url,
      }),
    );
}
