import type { APIRoute } from "astro";

import {
  GITHUB_ARCHITECTURE_URL,
  GITHUB_GUIDE_URL,
  GITHUB_LICENSE_URL,
  GITHUB_NOTICE_URL,
  GITHUB_RELEASES_URL,
  GITHUB_REPOSITORY_URL,
} from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a compact index that tells agents which links are canonical for Stego.
export const GET: APIRoute = () => {
  const body = `# Stego

> ${SITE_TAGLINE}. Stego is an independent, community-maintained MIT fork of the T3 Code source tree.

It runs on the user's own computer and drives Claude Code, Codex, Antigravity, Grok Build, OpenCode, Kiro, Pi, Muse Code, fx, and any ACP agent. What sets it apart:

- Usage limits: a thread or a bot's task that stops at a limit goes on with another account, first with the same model, then with other models and providers. Account pools and fallback chains set the order.
- Bots: one master for all projects, one captain for each, and bots below, each on its own AI. Live swarms put up to 16 agents to work at once.
- Work that can be checked: a playbook that every agent follows, a work record of what was asked and what came of it, and work rules.
- Speed: measured before and after each change, with the method and the limits in the linked pull requests.

Stego is not affiliated with, sponsored by, or endorsed by T3 Tools, Inc. Releases have files for Windows x64 and Linux x64. There are none for macOS, ARM, or phones yet.

## Canonical links

- [Stego homepage](${absoluteUrl("/")}): localized in English, Korean, Japanese, and Simplified Chinese
- [Tour](${absoluteUrl("/")}#bots): screens of the org chart, chat, live swarm, code thread, work record, and characters
- [Performance](${absoluteUrl("/")}#performance): times before and after each change, with sources
- [What's new](${absoluteUrl("/")}#news): every version since v0.3
- [User guide](${GITHUB_GUIDE_URL}): how to use each feature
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
