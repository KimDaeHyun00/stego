# Updating Stego

Stable versions are published on [GitHub Releases](https://github.com/KimDaeHyun00/stego/releases). There are no nightly builds, npm packages, or mobile store builds. Do not update Stego with upstream T3 Code releases, `npx t3`, Homebrew, winget, AUR, or Nix packages; those belong to upstream or are not published for Stego.

## Update the desktop app

The app looks for a new version when it starts and once an hour. When there is one, choose **Download**, then **Restart to update**. The restart interrupts running tasks ([what happens to them](#continue-threads-after-restarts)). You can also check by hand in **Settings → About**. On Linux, this works for the AppImage and the `.deb` package.

## Update the command line version

On the machine where the [`stego` command](./install.md#command-line-and-server) is installed, run:

```sh
stego update
```

It downloads the newest version and switches the machine to it, including the [background service](./background-service.md) when one is installed. Pass a version to get that one (`stego update 0.19.0`), and add `--allow-downgrade` to go back.

## Update a source checkout

From the checkout you use:

```sh
git pull
vp i
vp run build:pool-core
```

If you run the bundled server or desktop build rather than the dev server, rebuild it before restarting:

```sh
vp run build:desktop
```

Then restart the dev server, bundled server, or desktop shell you use. Use `git status` first if you keep local changes, and review migration notes or the commit log when jumping across a large range.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once Stego starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Updating from V1? Read [Threads from older Stego versions](./thread-migration.md).

## Update providers

Open **Settings → Providers** and click **Update now** on individual providers or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Provider updates are independent of Stego itself: they update tools such as Claude Code, Codex, or OpenCode through those tools' own package managers or updaters.

## Mobile builds

There is no Stego mobile store release to update. Development mobile clients are updated by rebuilding or reinstalling a client that matches your checkout; see [Install Stego](./install.md#mobile-app).

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names, or rebuild both from the same checkout.
- **Failed update**: Confirm you updated the host machine (not just the client) and that only one server owns the Stego home directory.
- **Desktop won't start**: Rebuild from a known-good commit or use the recovery window's **Copy details** for a bug report.
