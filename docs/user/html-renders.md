# Visual replies and MCP apps

Agents can render self-contained HTML visuals (charts, diagrams, tables, image collages, mockups), draw pictures, make short videos and show interactive MCP Apps inline in a thread on web, desktop, and mobile.

## Visual replies (HTML renders)

Ask an agent for a visual (e.g. "show this as a chart" or "make a collage of these screenshots"). The rendered page appears above the agent's reply, adapts to your light/dark theme, and runs sandboxed away from your Stego session.

- **Local images**: Embedded when published so they stay intact even if the original files move or are deleted. Only threads with Full access can reference a local image by path; other threads embed it as a `data:` URI.
- **Preview browser**: Before publishing, agents verify their visual with Stego's bundled headless Chromium (~120 MB one-time download, shared with [remote browser tabs](./remote-access.md#browser-host-setup)).
- **Network restrictions**: Previews can load public CDN assets but block private/local-network IPs. If Clash/Mihomo fake-IP DNS causes CDN loads to fail, inline the resource, add the host to `fake-ip-filter`, or switch proxy DNS to `redir-host`.

## Drawn pictures

Any agent can draw a photo, illustration, texture or cover, not only Codex. Ask for one, or let an agent that builds a page add the pictures the page needs. For charts, diagrams and icons it writes HTML or SVG instead.

- **Account**: The ChatGPT account signed in to [Codex](./providers-codex.md#connect-a-chatgpt-account) draws. If none is connected or it has no usage left, Nano Banana draws with the Google account signed in to [Antigravity](./providers-antigravity.md#set-up-antigravity). A picture takes about a minute and uses that account's allowance, with no extra bill: accounts that charge per use are never picked. With several accounts, the one with the most allowance left goes first.
- **Choosing**: Say "draw it with Nano Banana" or "draw it with ChatGPT". Only ChatGPT makes transparent backgrounds.
- **Files**: The picture appears in the thread, and at the end of the answer if the agent showed none there. Stego keeps the original with the thread and deletes both together, so agents copy what a project needs into the project.
- **Describing**: A short wish is enough. The agent writes the full description, draws pictures that belong together from the first one, and checks each for misspelled words and made-up facts before it shows it.
- **Editing**: Ask for a change and the agent sends the picture along. Only threads with Full access can send any other picture on your machine.
- **Turning it off**: **Settings → Threads → Pictures**. Codex threads keep Codex's own [image generation](./providers-codex.md#features-and-options), and Antigravity threads keep Antigravity's.

## Videos

Ask any agent for a video, such as "make a 15-second film about this app" or "make a reel for the bakery". The agent writes the film as an animated page, checks it, and Stego turns it into an mp4 that plays in the reply.

- **Good for**: Product and launch films, reels, explainers, animated numbers and titles. It cannot make footage of real people or places.
- **Checks**: Before it makes the file, the agent sees a sheet of pictures from the whole film and a list of text that overlaps, is cut off, is too small or disappears too soon.
- **On your computer**: Stego films the page with the same bundled browser that checks visual replies, so it costs nothing extra and the film is sent nowhere. A 15-second film takes about half a minute to make; writing it takes the agent several minutes.
- **Limits**: Silent, up to 2 minutes, up to 1920x1080 or 1080x1920, 30 pictures a second.
- **Files**: The film appears at the end of the answer if the agent did not place it. Stego keeps it with the thread and deletes both together, so ask the agent to copy it into the project if you want to keep it there.

## MCP apps

MCP servers supporting the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) standard render interactive UIs directly below their tool calls (supported on Codex and Claude Code 2.1.301+ on up-to-date Stego servers).

- **Safety**: Stego asks before an MCP app runs non-read-only server tools, posts messages to the thread, opens links (mobile), or saves files. Navigating away from its own page stops the app.
- **Session requirement**: Apps remain viewable after a turn ends, but interacting with them requires the thread's agent session to be running.
- **Full screen**: Expand an app full screen and press `Esc` (or the corner button) to return to the thread.
