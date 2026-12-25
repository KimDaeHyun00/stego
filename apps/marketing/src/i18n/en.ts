// Source strings. Every locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultTitle: "Stego",
    defaultDescription:
      "Stego brings Claude Code, Codex, and Antigravity together in one local workspace: unified AI provider accounts, auto-switching account pools, measured Rust-accelerated performance, and the Bots workspace.",
    socialImageAlt: "Stego and six felt bots under a starry sky",
    homeLabel: "Stego home",
    language: "Language",
    mitLicensed: "MIT licensed",
    unofficialFork: "Independent fork of T3 Code",
    navFeatures: "Features",
    navHow: "How it works",
    navBots: "Bots",
    navPerformance: "Performance",
    navInstall: "Download",
    navLicense: "License",
    navMenu: "Menu",
    github: "GitHub",
    footerReleases: "Releases",
    footerArchitecture: "Architecture",
    footerBrand: "Brand",
    footerTagline: "Independent, community-maintained, and open at the core.",
  },
  home: {
    title: "Stego | Many agents. One workspace.",
    description:
      "Use Claude Code, Codex, and Antigravity together in Stego, a local workspace with unified AI provider accounts, context-carrying account pools, measured Rust-accelerated performance, and the Bots workspace.",
    heroTitle: ["Many agents.", "One workspace."],
    heroSub: [
      "Use Claude Code, Codex, and Antigravity together.",
      "Write code in Code or hand off tasks to Bots.",
    ],
    heroPrimary: "Download Stego",
    heroSecondary: "Explore Bots",
    friends: {
      hint: "Tap a bot to say hello",
      mochi: { action: "Wake Mochi", reply: "Mochi: I’m awake!" },
      stego: { action: "Say hello to Stego", reply: "Stego: What shall we build?" },
      pico: { action: "Say hello to Pico", reply: "Pico: I’ll take a look!" },
    },
    bots: {
      title: "Meet Stego Bots",
      intro:
        "Follow a search bug from the first question to a tested fix. Pick a bot to see a different screen.",
      zoom: "Full size",
      note: "Captured in the development build with sample conversations and test results.",
      plan: {
        label: "Review a plan",
        caption:
          "Turn on plan approval to edit the proposed fix or send it back before work starts.",
        alt: "Stego waiting for approval on a three-step plan to restore search focus",
      },
      chat: {
        label: "Chat",
        caption:
          "Ask why the search field loses focus. Send the same message as a task without retyping it.",
        alt: "Pico explaining the focus bug with a code example",
      },
      queue: {
        label: "Task queue",
        caption:
          "Queue a mobile check while the fix waits for approval. Each bot takes one task at a time.",
        alt: "A mobile layout check waiting in Stego’s queue above the composer",
      },
      results: {
        label: "Results",
        caption:
          "See what changed and which tests the bot reports running, right in the conversation.",
        alt: "Nemo showing keyboard and mobile test results",
      },
      history: {
        label: "History",
        caption: "Open a completed task to revisit its summary and verification details.",
        alt: "Nemo’s task history with the mobile layout check expanded",
      },
      characters: {
        label: "Characters",
        caption:
          "Pick from 21 felt characters. Their expressions change as they work or wait for your approval.",
        alt: "The walking dinosaur and 21 choices in the character picker",
      },
    },
    pauseMotion: "Pause motion",
    playMotion: "Play motion",
    providersAria: "Agents Stego brings together",
    demo: {
      title: "When one account runs out, where does the work go?",
      sub: "An example with two Claude accounts and one Codex account connected.",
      note: "If you don't want provider switching, set up account pools only.",
      playLabel: "Play",
      pauseLabel: "Pause",
      activeText: "active",
      waitingText: "waiting",
      exhaustedText: "exhausted",
      poolLabel: "Account pool",
      steps: [
        {
          label: "Start with Claude A",
          title: "Same account every time",
          caption: "With account pinning on, each new message goes to the same account.",
          status: "Connected to Claude A",
        },
        {
          label: "Claude B in the same pool",
          title: "When Claude A hits its limit",
          caption: "When Claude A hits its limit, the pool picks the available Claude B first.",
          status: "Claude A exhausted, switching to Claude B",
        },
        {
          label: "Only if configured, Codex",
          title: "Both Claude accounts are out. Codex gets the conversation history.",
          caption:
            "When both accounts hit their limits, your pre-connected Codex picks up the conversation history in a new session.",
          status: "Codex A continues the conversation",
        },
      ],
    },
    featureEmpty: "No feature matches that search.",
    featuresTitle: "What you can do with Stego",
    featuresSub:
      "Connect the accounts you use, watch their usage, and pick up your work from another device.",
    featureSearchPlaceholder: "Search features",
    features: [
      {
        name: "AI Provider Account Pools & Unified Model Picker",
        body: "Add isolated Claude, Codex, and Antigravity accounts in one click, import local agy logins without browser OAuth, and switch accounts cleanly inside a provider-grouped picker with full reasoning effort and Fast mode across both Code and Bots.",
        detail: "provider-grouped picker · unified reasoning effort · local agy import",
      },
      {
        name: "Continue work across accounts",
        body: "When one account hits its limit, the next account in the pool takes over. If you allow it, the conversation history can move to a new session on another provider.",
        detail: "auto-switch on limit · configurable fallback chains",
      },
      {
        name: "Sidebar Bots & One-Line /stgswarm",
        body: "See active and waiting bots right above your thread list, launch parallel multi-agent swarms with /stgswarm from chat, and use built-in /stggrill-me, /stgplan, and /stgreview commands without patching official CLIs.",
        detail: "sidebar bots · /stgswarm · /stggrill-me · /stgplan · /stgreview",
      },
      {
        name: "Analyze usage history",
        body: "A Rust scanner reads conversation logs directly. In our benchmarks it scanned Claude logs 5.68 times faster and Codex logs 5.82 times faster.",
        detail: "byte-exact results",
      },
      {
        name: "Handle terminal output",
        body: "Heavy agent output is processed in a Rust daemon before it reaches the interface, keeping the app responsive during long streaming turns.",
        detail: "64–79% less main-thread CPU",
      },
      {
        name: "Check usage",
        body: "See how much of each account's quota window is used before you start a long task, not after it stalls.",
        detail: "per-account quota windows",
      },
      {
        name: "Run on your own computer",
        body: "Stego runs locally and is MIT-licensed open source. Control it from the web, desktop, or mobile, including other devices on your network.",
        detail: "MIT · local, LAN, or remote",
      },
    ],
    performanceTitle: "Before and after Rust",
    performanceSub:
      "Time spent scanning conversation history, processing terminal output, and totaling usage, measured under identical conditions. Real-world speed depends on your machine and workload.",
    performancePillars: [
      {
        value: "5.68–5.82×",
        label: "end-to-end scan speedup",
        detail: "142.8→25.1 ms Claude · 182.0→31.3 ms Codex",
      },
      {
        value: "−64–79%",
        label: "main-thread CPU on heavy turns",
        detail: "default-on daemon ingestion · terminal visibility 398.8→91.0 ms median",
      },
      {
        value: "0.07–0.10 ms",
        label: "aggregation compute per query",
        detail: "down from 20–26 ms inside the daemon; fixed IPC cost remains outside this number",
      },
    ],
    performanceChart: {
      headlineValue: "91.0 ms",
      headlineLabel: "median terminal visibility",
      note: "Paired before/after measurements. Lower is better; bar length is linear.",
      notesLabel: "Measurement method and caveats",
      pairLabels: {
        scanClaude: "scan · Claude",
        scanCodex: "scan · Codex",
        terminal: "terminal visibility",
        usage: "usage aggregation",
      },
      bars: [
        { label: "scan · Claude TS", value: "142.8 ms", ms: "142.8", kind: "before" },
        { label: "scan · Claude Rust", value: "25.1 ms", ms: "25.1", kind: "after" },
        { label: "scan · Codex TS", value: "182.0 ms", ms: "182.0", kind: "before" },
        { label: "scan · Codex Rust", value: "31.3 ms", ms: "31.3", kind: "after" },
        { label: "terminal · legacy", value: "398.8 ms", ms: "398.8", kind: "before" },
        { label: "terminal · daemon", value: "91.0 ms", ms: "91.0", kind: "after" },
        { label: "usage · before", value: "26.4 ms", ms: "26.4", kind: "before" },
        { label: "usage · rollup", value: "0.10 ms", ms: "0.10", kind: "after" },
      ],
    },
    performanceNote:
      "Benchmark notes: scan used synthetic provider-shaped corpora of about 52 MiB per provider on a Windows i7-13700 machine, median of three warm runs, and byte-exact parity was required. Ingestion numbers come from heavy-turn and paragraph-burst harnesses; absolute timings are machine- and workload-dependent. Usage numbers measure daemon-side aggregation compute, not the whole query. Chaos soaks ran about 150 minutes per provider before default-on.",
    performanceLinks: {
      scan: "Scan benchmark notes",
      ingestion: "Ingestion measurement notes",
      usage: "Usage rollup notes",
    },
    measurement: {
      measureLabel: "Pillar",
      providerLabel: "Provider",
      beforeLabel: "Before",
      afterLabel: "After",
      resultLabel: "Measured result",
      methodLabel: "Method",
      caveatLabel: "Caveat",
      cases: [
        {
          pillar: "scan",
          pillarLabel: "Scan",
          provider: "claude",
          providerLabel: "Claude",
          before: "142.8 ms",
          after: "25.1 ms",
          result: "5.68× faster end to end",
          method: "production-shaped usage scan · median of three warm runs",
          caveat: "synthetic 51.8 MiB corpus · one Windows machine",
        },
        {
          pillar: "scan",
          pillarLabel: "Scan",
          provider: "codex",
          providerLabel: "Codex",
          before: "182.0 ms",
          after: "31.3 ms",
          result: "5.82× faster end to end",
          method: "production-shaped usage scan · median of three warm runs",
          caveat: "synthetic 51.1 MiB corpus · one Windows machine",
        },
        {
          pillar: "ingestion",
          pillarLabel: "Ingestion",
          provider: "claude",
          providerLabel: "Claude",
          before: "raw stdout through TypeScript",
          after: "Rust daemon in front",
          result: "64–79% less main-thread CPU",
          method: "heavy-turn burst/paced harnesses, paired runs",
          caveat: "range across workload shape; absolute CPU varies by machine",
        },
        {
          pillar: "ingestion",
          pillarLabel: "Ingestion",
          provider: "codex",
          providerLabel: "Codex",
          before: "1,331.9 MiB raw input",
          after: "655.6 MiB reduced output",
          result: "50.78% fewer cross-process bytes",
          method: "150.1 minute chaos-inclusive daemon-front soak",
          caveat: "semantic fixture traffic; not a promise for every model workload",
        },
        {
          pillar: "usage",
          pillarLabel: "Usage accounting",
          provider: "claude",
          providerLabel: "Claude",
          before: "20.3 ms",
          after: "0.07 ms",
          result: "aggregation compute nearly eliminated",
          method: "per-file rollups reused across distinct windows",
          caveat: "daemon compute only; fixed prepare/IPC cost remains",
        },
        {
          pillar: "usage",
          pillarLabel: "Usage accounting",
          provider: "codex",
          providerLabel: "Codex",
          before: "26.4 ms",
          after: "0.10 ms",
          result: "aggregation compute nearly eliminated",
          method: "per-file rollups reused across distinct windows",
          caveat: "daemon compute only; fixed prepare/IPC cost remains",
        },
      ],
    },
    installTitle: "Download Stego",
    sourceTitle: "Run from source",
    installBody: "Get the installer for your operating system, or run it yourself from source.",
    installCommands: [
      "git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git",
      "cd stego",
      "vp i",
      'vp run dev --home-dir "C:/path/to/.stego-dev-home"',
    ],
    installNote:
      "Windows quick-start example; use any isolated Stego home directory on macOS or Linux. Requires Git, Node and pnpm through Vite+, and Rust for native crates.",
    installReleases: "Follow releases",
    installArchitecture: "Read the architecture",
    releaseTitle: "Desktop app",
    releaseBody: "On environments without an installer, the GitHub releases list opens instead.",
    download: {
      generic: "Download Stego",
      windows: "Download for Windows",
      windowsArch: "Download for Windows ({arch})",
      macos: "Download for macOS",
      macosArch: "Download for macOS ({arch})",
      linux: "Download for Linux",
      linuxArch: "Download for Linux ({arch})",
      viewReleases: "View releases",
      notePending: "You can check the latest release on GitHub.",
      noteDirect: "{version} · direct download",
      noteFallback: "No matching download found for this device. See all releases.",
      noteError: "Could not check the latest release. Check GitHub for downloads.",
      directDownload: "Download",
      releasesPage: "Releases page",
      unavailable: "View releases list",
    },
    copyCommands: "Copy commands",
    copiedCommands: "Copied",
    copyFailedCommands: "Copy failed. Select the commands manually",
    licenseTitle: "Open source and licensing",
    licenseParagraphs: [
      "Stego is an independent project built on T3 Code, which is released under the MIT license. Original copyright and license notices are preserved, and the project is not affiliated with or sponsored by T3 Tools, Inc.",
      "The MIT license applies to the source code. The Stego name and the pixel stegosaurus are trademarks of this project.",
    ],
    licenseSignoff: "The Stego maintainers",
    licenseSignoffRole: "community fork · MIT source",
    licenseCta: "Read NOTICE.md",
    licenseLicenseCta: "Read the MIT license",
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
