# Contributing to Stego

Stego is an independent, community-maintained fork of the MIT-licensed T3 Code source code. The project is pre-release, so the most useful contributions are reproducible bug reports, documentation corrections, measured performance data, and small focused fixes.

## Before you start

- Read [AGENTS.md](./AGENTS.md). It describes the architecture boundaries, verification expectations, and repository-specific traps for both people and coding agents.
- Search existing issues and pull requests before starting new work.
- Report bugs with the [bug report form](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml).
- Propose larger behavior changes with the [feature request form](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml) before opening a large PR.
- Report suspected vulnerabilities privately through the [security policy](./SECURITY.md), never in a public issue.

## Build and run

Install Git, [Vite+](https://viteplus.dev/guide/), and Rust stable. On Windows, clone with long paths enabled:

```sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev
```

Open the pairing URL printed by the dev runner. See [docs/operations/00_development.md](./docs/operations/00_development.md) for dev-server state, ports, seeded data, mobile/desktop commands, and local artifact builds.

## Checks

Run focused checks while iterating, then run CI's branch-scoped check before opening or updating a PR:

```sh
vp run check:changed
```

Useful focused commands include:

```sh
vp test run <files>
vp lint <files>
vp run --filter <package> typecheck
```

Rust crate changes also need the relevant Cargo tests. Do not point a dev server at a live `~/.stego/userdata` directory, and do not kill processes by matching repository paths; [AGENTS.md](./AGENTS.md) explains both hazards.

## Pull requests

- Keep one problem per PR. Include the contracts, server, client, test, and documentation changes that problem needs, but split independent cleanup into another PR.
- Use a conventional commit title in plain language, such as `fix(web): draft hero no longer flashes the wrong brand`.
- Explain the problem, the smallest coherent fix, and the verification evidence. "Tests pass" is not enough by itself.
- UI changes need before/after screenshots; motion or timing changes need a short recording. Upload evidence to the PR instead of committing it.
- Do not commit implementation plans, agent scratch files, or generated PR-only assets.
- Expect pre-release architecture boundaries to be enforced. If a change touches pool selection, failover, the Rust daemon, provider compatibility, or remote behavior, explain that boundary in the PR template.

## Repository triage automation

The repository currently carries PR/issue triage automation in `.github/workflows` and trust lists in `.github/VOUCHED.td` and `.github/TRIAGE_EXEMPTIONS.td`. Until maintainers change that automation, these mechanical rules can apply:

<a id="open-pr-limit"></a>

### Open PR limit

Authors the automation treats as unvouched can have 3 open PRs. A newer fourth PR can be closed automatically until one of the older PRs is merged or closed.

<a id="conflict-window"></a>

### Conflict window

A conflicting unvouched PR can receive a `needs-rebase` label. If it still conflicts after 7 days with no activity, it can be closed automatically. Rebase the branch and open a focused replacement that links the old PR if the change is still needed.

<a id="closure-and-reconsideration"></a>

### Closure and reconsideration

A PR carrying the triage closing notice can be closed after 72 hours without activity. Address the notice and comment on the PR, or open a focused replacement that links it.

<a id="bans"></a>

### Bans

Accounts explicitly denounced in `.github/VOUCHED.td` can have new issues and PRs closed automatically. Do not use automation or alternate accounts to evade triage limits.

## License and attribution

Stego's source code is available under the [MIT License](./LICENSE). Contributions are accepted under that license. Preserve the original T3 Code copyright and permission notices documented in [NOTICE.md](./NOTICE.md).

Stego is unofficial and is not affiliated with T3 Tools, Inc. Do not use upstream T3 names, logos, domains, or branding in a way that implies affiliation; see [TRADEMARK.md](./TRADEMARK.md) for the upstream trademark boundary.
