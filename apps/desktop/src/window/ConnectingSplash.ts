import type { DatabaseMigrationProgress } from "@stego-dev/contracts";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";

/** Stego in whole pixels, 23 by 17: the web client's StegoMark without the room around it. */
const STEGO_PATH =
  "M11 0h1v1h-1zM10 1h3v1h-3zM7 2h1v1h-1zM10 2h3v1h-3zM15 2h1v1h-1zM6 3h3v1h-3zM10 3h3v1h-3zM14 3h3v1h-3zM6 4h3v1h-3zM10 4h3v1h-3zM14 4h3v1h-3zM7 5h9v1h-9zM17 5h3v1h-3zM6 6h16v1h-16zM4 7h16v1h-16zM21 7h2v1h-2zM2 8h20v1h-20zM0 9h16v1h-16zM17 9h3v1h-3zM2 10h4v1h-4zM7 10h8v1h-8zM3 11h3v1h-3zM7 11h2v1h-2zM13 11h2v1h-2zM7 12h2v1h-2zM13 12h2v1h-2zM7 13h2v1h-2zM13 13h2v1h-2zM7 14h2v1h-2zM13 14h2v1h-2zM7 15h2v1h-2zM13 15h2v1h-2zM6 16h4v1h-4zM12 16h4v1h-4z";
/** Its three plates, to be lit one after the other. */
const PLATES = ["M7 2h1v1h1v2h-3v-2h1z", "M11 0h1v1h1v4h-3v-4h1z", "M15 2h1v1h1v2h-3v-2h1z"]
  .map((plate, index) => `<path d="${plate}" style="--at:${index * 0.24}s"/>`)
  .join("");

const LOOK = `
:root{--light:#346bf1;--y:128px;--r:640px;--middle:50% calc(var(--y) + var(--r))}
html,body{margin:0;height:100%}
body{overflow:hidden;font:13px/18px system-ui,-apple-system,'Segoe UI',sans-serif;-webkit-user-select:none;user-select:none;-webkit-app-region:drag}
body,div,svg{position:relative}
.sky,.edge,svg,p{position:absolute}
.sky,.edge{inset:0}
.sky{background:radial-gradient(170px 34px at 50% var(--y),light-dark(oklch(from var(--light) .97 calc(c*.06) h),oklch(from var(--light) .84 calc(c*.4) h)),light-dark(oklch(from var(--light) .92 calc(c*.2) h/50%),oklch(from var(--light) .7 calc(c*.7) h/42%)) 30%,light-dark(oklch(from var(--light) .86 calc(c*.36) h/16%),oklch(from var(--light) .6 c h/12%)) 64%,transparent),radial-gradient(118% 112px at 50% var(--y),light-dark(oklch(from var(--light) .79 calc(c*.52) h),oklch(from var(--light) .38 calc(c*.84) h)),light-dark(oklch(from var(--light) .88 calc(c*.28) h),oklch(from var(--light) .27 calc(c*.54) h)) 46%,transparent);mask:radial-gradient(circle at var(--middle),transparent calc(var(--r) - 1px),#000 var(--r))}
.edge{background:radial-gradient(circle at var(--middle),transparent calc(var(--r) - 40px),oklch(from var(--light) .5 c h/32%) calc(var(--r) - 9px),oklch(from var(--light) .72 calc(c*.72) h) calc(var(--r) - 3px),oklch(from var(--light) .93 calc(c*.2) h) calc(var(--r) - 1px),transparent calc(var(--r) + 1px));mask:radial-gradient(62% 100% at 50% var(--y),#000 24%,rgb(0 0 0/22%))}
svg{left:calc(50% - 46px);top:calc(var(--y) - 68px);width:92px;height:68px;fill:var(--light);shape-rendering:crispEdges}
path+path{fill:light-dark(#fff,#dbe7ff);opacity:0}
p{top:calc(var(--y) + 32px);left:0;right:0;margin:0;text-align:center;font-variant-numeric:tabular-nums}
@keyframes lit{0%,46%,100%{opacity:0}8%,24%{opacity:1}}
@media (prefers-reduced-motion:no-preference){path+path{animation:lit 2.2s calc(.3s + var(--at)) linear infinite}}
@media (forced-colors:active){.sky,.edge{display:none}}`.replaceAll("\n", "");

/**
 * The web client's loading screen in a window of 360 by 220, for the time in which there is no server
 * yet to load the client from. A new step loads the page again, so nothing in it enters.
 */
export function connectingSplashUrl(input: {
  readonly dark: boolean;
  readonly background: string;
  readonly progress: DatabaseMigrationProgress | null;
}): string {
  const { dark, background, progress } = input;
  const message =
    progress === null
      ? m(msg("Connecting to WSL…"))
      : m(
          msg`Upgrading database (${{ current: String(progress.current) }} of ${{ total: String(progress.total) }})`,
        );
  const colors = `:root{color-scheme:${dark ? "dark" : "light"}}body{background:${background};color:${dark ? "#c3cddb" : "#46515f"}}`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>${colors}${LOOK}</style></head><body><div class="sky"></div><div class="edge"></div><svg viewBox="0 0 23 17"><path d="${STEGO_PATH}"/>${PLATES}</svg><p>${message}</p></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}
