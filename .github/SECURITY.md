# Security policy

Please report suspected Stego vulnerabilities privately through GitHub Security Advisories:

[Report a vulnerability](https://github.com/KimDaeHyun00/stego/security/advisories/new)

Do not open a public issue with reproduction details before maintainers have had a reasonable opportunity to investigate and respond. If private reporting is unavailable, open only a minimal public issue asking for a private contact path; do not include exploit steps, secrets, tokens, or user data.

Useful reports include:

- the commit or release affected;
- the trust boundary crossed and practical impact;
- a minimal reproduction or proof of concept;
- the operating system, client surface, provider, and deployment mode when relevant;
- whether the issue is specific to Stego's pool, failover, Rust daemon, Tauri, or fork changes, or appears inherited from upstream T3 Code.

Research only systems you own or are explicitly authorized to test. Do not run proofs of concept against another person's Stego server, live state directory, provider account, or remote environment.

Stego is an unofficial fork. Vulnerabilities that affect only upstream T3 Code should be reported to upstream through its own policy; vulnerabilities affecting this fork should be reported here even when inherited code is involved.
