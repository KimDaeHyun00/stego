import { describe, expect, it } from "vite-plus/test";

import {
  T3_CODE_DARK_THEME_COLORS,
  T3_CODE_LIGHT_THEME_COLORS,
  type ThemeAppearance,
} from "./themePalettes.ts";
import { STANDARD_THEME_PREVIEW_COLORS } from "./themePreview.ts";

describe("standard theme preview colors", () => {
  it.each(["light", "dark"] as const)(
    "uses the standard %s runtime palette",
    (appearance: ThemeAppearance) => {
      const palette =
        appearance === "light" ? T3_CODE_LIGHT_THEME_COLORS : T3_CODE_DARK_THEME_COLORS;
      const preview = STANDARD_THEME_PREVIEW_COLORS[appearance];

      expect(preview).toEqual({
        canvas: palette.canvas,
        accent: palette.accent,
        messageAction: palette.messageAction,
        sidebar: palette.sidebar,
        surface: palette.surface,
        accentSurface: palette.accentSurface,
        messageSurface: palette.messageSurface,
      });
      expect(preview.accent).toBe(preview.messageAction);
    },
  );
});
