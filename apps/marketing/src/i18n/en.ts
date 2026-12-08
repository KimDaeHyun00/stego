// Source strings. Every locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultTitle: "Stego",
    defaultDescription:
      "Stego is the open-source, Rust-accelerated control plane for coding agents across multiple accounts.",
    socialImageAlt:
      "Stego: a pixel-stegosaurus brand for the multi-account control plane for coding agents.",
    homeLabel: "Stego home",
    language: "Language",
    mitLicensed: "MIT licensed",
    unofficialFork: "Independent fork of T3 Code",
    navFeatures: "Features",
    navPerformance: "Performance",
    navInstall: "Install",
    navLicense: "License",
    github: "GitHub",
    footerTagline: "Independent, community-maintained, and open at the core.",
  },
  home: {
    title: "Stego | The multi-account control plane for coding agents",
    description:
      "Run Claude Code, Codex, Gemini, and terminal-native agents from one fast GUI with quota-aware account pools, cross-provider failover chains, and Rust-powered local performance.",
    heroEyebrow: "Independent MIT fork of T3 Code",
    heroTitle: ["Every agent account.", "One fast cockpit."],
    heroSub:
      "Stego orchestrates Claude Code, Codex, Gemini, and terminal-native agents across quota-aware account pools, then keeps work moving with cross-provider failover chains and a Rust-accelerated local core.",
    heroProof: [
      "Quota-aware multi-account pools",
      "Claude → Codex → Gemini failover",
      "MIT open source",
    ],
    download: {
      generic: "Download Stego",
      windows: "Download for Windows",
      windowsArch: "Download for Windows ({arch})",
      macos: "Download for macOS",
      macosArch: "Download for macOS ({arch})",
      linux: "Download for Linux",
      linuxArch: "Download for Linux ({arch})",
      viewReleases: "View releases",
      github: "Star on GitHub",
      notePending:
        "Desktop packaging is in flight. Until the first assets publish, this honestly opens the GitHub releases page.",
      noteDirect: "{version} · direct download",
      noteFallback: "No matching asset in the latest release yet; opening the releases page.",
      noteError: "Could not check the latest release; opening the releases page.",
      allPlatforms: "All platforms",
      directDownload: "Direct asset",
      releasesPage: "Releases page",
      unavailable: "Not in latest release",
    },
    visual: {
      poolTitle: "Claude pool",
      poolCaption: "3 isolated official CLI profiles",
      accountOne: "work · 42% used",
      accountTwo: "personal · cooldown ends 14:00",
      accountThree: "backup · available",
      chainTitle: "Failover chain",
      chainStepOne: "Claude pool exhausted",
      chainStepTwo: "Codex continues with context",
      chainStepThree: "Gemini waits as fallback",
      rustLabel: "Rust scan path",
      rustValue: "5.68–5.82×",
      rustCaption: "end-to-end usage scan",
    },
    featuresEyebrow: "Built for heavy agent users",
    featuresTitle: "The control plane rate limits forgot.",
    featuresSub:
      "Stego keeps the proven T3 Code orchestration core, then sharpens it around account pooling, explicit continuation, and native-speed local work.",
    features: [
      {
        title: "Multi-account pools",
        body: "One click gathers existing Claude Code, Codex, or Gemini profiles into a pool. Stego tracks quota windows, cooldowns, health, and thread affinity across isolated official CLI homes. No credential extraction, no token resale.",
      },
      {
        title: "Cross-provider failover chains",
        body: "When one provider family runs out, a chain can continue Claude → Codex → Gemini with a portable full-context handoff. The timeline explains every hop, and active turns never silently migrate accounts.",
      },
      {
        title: "Rust-native hot paths",
        body: "Transcript scanning already runs in Rust. In the recorded measurement, the M1 scan-cache pushdown made the usage-scan path 5.68× faster end to end for Claude and 5.82× faster for Codex, while cutting wire payload by 82–90% versus the previous daemon response and preserving byte-exact parity.",
      },
      {
        title: "A lighter desktop direction",
        body: "Tauri v2 is the desktop destination: a small native shell around the local control plane and Rust pool daemon. The inherited Electron app remains only as compatibility while the transition proves itself.",
      },
      {
        title: "Every surface stays in play",
        body: "Web is the primary control surface today, with desktop and mobile compatibility retained from the upstream architecture. Local, LAN, and remote control remain first-class rather than bolted on.",
      },
      {
        title: "Open at the core",
        body: "MIT from the first commit. Stego preserves T3 Code attribution, documents its fork provenance, and invites forks of its own. No hosted lock-in is required to use the whole thing.",
      },
    ],
    performanceEyebrow: "Measured, not vibes",
    performanceTitle: "Rust where the hot path hurts.",
    performanceSub:
      "The first native win is the usage/transcript scanning path: provider-shaped JSONL sessions scanned through the M1 scan-cache pushdown, measured end to end against the production TypeScript reader.",
    performanceScanBarLabels: {
      typescriptBaseline: "TypeScript baseline",
      claudeScanCache: "scan-cache e2e · Claude",
      codexScanCache: "scan-cache e2e · Codex",
    },
    performanceMetrics: [
      {
        value: "5.68×",
        label: "Claude end-to-end speedup",
        detail: "142.8 ms TypeScript baseline → 25.1 ms scan-cache path",
      },
      {
        value: "5.82×",
        label: "Codex end-to-end speedup",
        detail: "182.0 ms TypeScript baseline → 31.3 ms scan-cache path",
      },
      {
        value: "82–90%",
        label: "smaller wire payload",
        detail: "compact scan-cache rows versus the previous full-object daemon response",
      },
      {
        value: "byte-exact",
        label: "result parity",
        detail: "decoded scan-cache rows match the TypeScript results exactly",
      },
    ],
    performanceNote:
      "Benchmark caveat: synthetic provider-shaped corpora of about 52 MiB each, a Windows i7-13700 machine, median of three timed runs after warm-up. End-to-end means the usage/transcript scanning path, including daemon transport and TypeScript post-processing. Raw scan-engine microbenchmarks still reach up to 11.31× parallel scanning for Claude and 11.11× for Codex, with peak RSS 7.16× lower for Claude and 8.21× lower for Codex, but those scan-only numbers are secondary. Directional, not a cross-platform guarantee.",
    performanceLink: "Read the benchmark notes",
    howEyebrow: "How it works",
    howTitle: "Pools first. Chains second. No magic accounts.",
    howSteps: [
      {
        title: "Connect official CLIs",
        body: "Claude Code, Codex, and Gemini accounts stay in isolated vendor-controlled CLI homes. Stego supervises processes; it does not extract tokens or clone credential stores.",
      },
      {
        title: "Create a pool in one click",
        body: "When two or more accounts exist, Stego can gather them into a pool. Choose least-used, earliest-reset, round-robin, or priority routing with inspectable health and cooldowns.",
      },
      {
        title: "Chain providers for continuation",
        body: "Order pools or individual accounts into a failover chain. Exhaustion moves the cursor forward, loops are blocked, and cross-provider continuation carries context instead of starting over.",
      },
    ],
    installEyebrow: "Run it",
    installTitle: "Releases are being packaged. Source is ready.",
    installBody:
      "The download buttons already understand real release assets, but the first Stego desktop release is still pending. Today the honest way to run Stego is from the repository:",
    installCommands: [
      "git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git",
      "cd stego",
      "vp i",
      'vp run dev --home-dir "C:/path/to/.stego-dev-home"',
    ],
    installNote:
      "Windows quick-start example; use any isolated Stego home directory on macOS or Linux. Requires Git, Node via Vite+, pnpm through Vite+, and Rust for native crates.",
    installReleases: "Follow releases",
    installArchitecture: "Read the architecture",
    licenseEyebrow: "Open at the core",
    licenseTitle: "MIT, with honest attribution.",
    licenseBody:
      "Stego is an independent, community-maintained fork of the MIT-licensed T3 Code source code. The original copyright and permission notices are preserved. Stego is not affiliated with, sponsored by, or endorsed by T3 Tools, Inc.",
    licensePoints: [
      "MIT license for the Stego source tree",
      "Original T3 Code copyright and permission notices preserved",
      "Independent pixel-Stegosaurus brand and trademark boundaries",
    ],
    licenseCta: "Read NOTICE.md",
    licenseLicenseCta: "Read the MIT license",
    ctaTitle: "Put every agent account to work.",
    ctaSub:
      "Star the repository, follow the first packaged release, or run Stego from source today.",
    ctaPrimary: "Download Stego",
    ctaSecondary: "Star on GitHub",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
