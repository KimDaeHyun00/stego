import type { APIRoute } from "astro";

import {
  GITHUB_ARCHITECTURE_URL,
  GITHUB_LICENSE_URL,
  GITHUB_NOTICE_URL,
  GITHUB_RELEASES_URL,
  GITHUB_REPOSITORY_URL,
} from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a compact index that tells agents which links are canonical for Stego.
export const GET: APIRoute = () => {
  const body = `# Stego

> ${SITE_TAGLINE}. Stego is an independent, community-maintained MIT fork of the T3 Code source tree, focused on quota-aware multi-account pools, cross-provider failover chains, and Rust-accelerated local performance.

Stego is not affiliated with, sponsored by, or endorsed by T3 Tools, Inc. Download links on the homepage resolve to real release assets when they exist and fall back to the releases page otherwise.

## Canonical links

- [Stego homepage](${absoluteUrl("/")}): localized in English, Korean, Japanese, and Simplified Chinese
- [Bots workspace](${absoluteUrl("/")}#bots): see the character picker, chat, plan approval, queued work, and task results.
- [Source code](${GITHUB_REPOSITORY_URL}): MIT-licensed repository
- [Releases](${GITHUB_RELEASES_URL}): release builds and changelogs
- [Architecture](${GITHUB_ARCHITECTURE_URL}): pool, failover, Rust, and Tauri direction
- [MIT license](${GITHUB_LICENSE_URL})
- [Fork attribution notice](${GITHUB_NOTICE_URL})

## Run from source

\`\`\`sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev --home-dir "C:/path/to/.stego-dev-home"
\`\`\`
`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
