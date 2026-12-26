# FAQ

## Is Stego a harness?

No. A harness turns an LLM into an agent (tools, execution loop, and results)—like Claude Code's Agent SDK or Codex App Server. Stego drives those harnesses through one fast interface; it does not work without at least one installed agent.

Bring your own: Claude Code, Codex, Grok Build, OpenCode, Google Antigravity, Kiro, Pi, Muse Code, fx, or any [ACP agent](./providers-acp.md). See [Provider setup](./install.md#providers). (Longer read: [What is a harness?](https://t3.gg/blog/post/what-is-a-harness))

## Why use Stego instead of Claude Code or the Codex app?

- **Bring your own subscription**: Use Claude, Codex, and every other agent you already have installed in one place.
- **Remote-first**: Run `stego up` on any box and drive it from anywhere.
- **Mobile clients**: Approve steps, review PRs, and steer threads from source-built iOS and Android clients.
- **Open source (MIT)**: Fork the source code under your own branding if you ever want something different.

## Can I use Stego with my Claude Code subscription?

Yes.

## How much does Stego cost?

Nothing for the source code. You pay your own model/agent providers. The Stego fork does not operate a hosted app, Connect relay, or paid machine tier. T3 Connect is an inherited optional integration; any deployment you configure has its own terms. LAN, Tailscale, and direct pairing do not require a Stego-hosted service.

## Can I fork or redistribute Stego?

Yes, for the source code. The [MIT License](../../LICENSE) covers source code only. Preserve the upstream copyright and permission notices documented in [NOTICE.md](../../NOTICE.md). A public fork or derivative build must use its own branding and must not imply affiliation with either T3 Tools, Inc. or the Stego project. See [TRADEMARK.md](../../TRADEMARK.md) for the upstream trademark boundary.

## Is there a machine limit?

LAN, Tailscale, and direct pairing have no Stego-imposed account machine limit. T3 Connect machine limits belong to whichever Connect deployment a build is configured to use; the Stego fork does not operate one. See [Remote access](./remote-access.md).

## Why is my Claude 5-hour limit draining so fast?

Current Stego builds drain your Claude 5-hour limit at the same rate as Claude Code directly (an earlier inherited Anthropic Agent SDK discrepancy has been resolved). If you still see it, [update Stego](./updating.md) on the machine running your agents.

## How do I use Stego remotely?

Your agents run wherever the Stego server runs (desktop, server, or VPS). Start Stego on that machine and connect through its locally served web app, LAN pairing, or Tailscale. T3 Connect is an inherited optional cloud integration and [app.t3.codes](https://app.t3.codes) is upstream-hosted; neither is operated by the Stego fork. See [Remote access](./remote-access.md).

## How do I use Stego on my phone?

There is no Stego App Store or Google Play release yet. Build a development mobile client from source, then connect it to your computer with a pairing link or another configured route. The phone is a remote control—your host computer runs the agents and must stay on. See [Mobile app](./install.md#mobile-app) and [Remote access](./remote-access.md).

## Why does T3 Connect keep disconnecting?

Open **Settings → Environments**, select the machine, and choose **Details**—the first failed check identifies the cause. See [T3 Connect troubleshooting](./stego-connect-troubleshooting.md). Tailscale also works great as a direct fallback.

## Will I get banned for using my subscription?

No one can guarantee a provider's enforcement decision. Stego uses the official provider CLIs and does not create accounts, hide account selection, or bypass quota/authentication rules, but you remain responsible for following each provider's terms.

## Can I add a bunch of accounts for one provider?

Yes. Multi-account pools and ordered failover chains are core Stego fork features. Pool membership is explicit configuration over provider accounts you are entitled to use. Without a pool, work that stops at a usage limit goes on with another account you added that has room ([Usage limits](./usage.md#when-an-account-is-used-up)). Stego does not create spare accounts, hide account selection, or bypass provider quota rules. Separate work/personal accounts are documented for [Codex](./providers-codex.md#use-multiple-accounts) and [Claude](./providers-claude.md#multiple-accounts-and-presets), and externally managed usage hubs can be displayed under Usage ([Connect a hub](./usage.md#connect-a-cliproxyapi-hub)).

## Can I use an API key or OpenRouter instead of a subscription?

Yes. Add another provider instance in **Settings → Providers** with its own environment variables and endpoint (your subscription setup stays untouched). See [OpenRouter for Claude](./providers-claude.md#openrouter-and-local-routers) and [Providers](./install.md#providers).

## Does Stego support local models?

No. Stego focuses on frontier coding agents.

## Does my code go to Stego servers?

No. Code and prompts go directly from your machine to your chosen provider. With T3 Connect, traffic travels over a Cloudflare tunnel (`cloudflared` on your machine); the configured Connect relay coordinates the link without proxying your HTTP/WebSocket sessions.

Stego sends basic product usage events (provider, model, token totals—no prompts or file contents). Disable with `STEGO_TELEMETRY_ENABLED=false` or `DO_NOT_TRACK=1`. See [Product usage data](./telemetry.md).

## Worktrees are eating my disk. How do I clean them up?

Enable automatic cleanup or run **Delete now** in **Settings → Worktrees → Cleanup**. See [Storage cleanup](./project-settings.md#storage-cleanup).

## Is there voice input?

Yes—on-device speech on iOS, Android, and macOS 26+ desktop, or via a paired environment on web/desktop/mobile. See [Voice input](./voice-input.md).

## Does it work on Windows, Mac, and Linux?

The source tree supports Windows, macOS, and Linux server/web use, with desktop and mobile packaging still in progress. Windows users can also run agents inside WSL. There are no published prebuilt platform packages yet; see [Install](./install.md).

## Why is my provider not showing up?

Usually the provider CLI is not installed, not signed in, or not on the `PATH` of the **server machine** (especially with version managers). Authenticate on the server machine first (e.g. `codex login` or `claude auth login`) and set **Binary path** in **Settings → Providers** if needed.
