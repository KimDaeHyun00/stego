// Source strings. Every locale must provide the same shape (see `Messages`).
// `{name}` placeholders are filled at render time and must survive translation.
export const en = {
  layout: {
    defaultTitle: "Stego",
    defaultDescription:
      "Stego is a workspace on your own computer for Claude Code, Codex, Antigravity, Grok Build, and other coding agents. Code with an agent yourself, or hand the work to a team of bots. When an account reaches its usage limit, another one goes on.",
    socialImageAlt: "Stego and six felt bots under a starry sky",
    homeLabel: "Stego home",
    language: "Language",
    mitLicensed: "MIT licensed",
    unofficialFork: "Independent fork of T3 Code",
    navTour: "Tour",
    navLimits: "Usage limits",
    navFeatures: "Features",
    navPerformance: "Performance",
    navNews: "What’s new",
    navInstall: "Download",
    navLicense: "License",
    navMenu: "Menu",
    github: "GitHub",
    footerGuide: "User guide",
    footerReleases: "Releases",
    footerArchitecture: "Architecture",
    footerBrand: "Brand",
    footerTagline: "Independent, community-maintained, and open at the core.",
  },
  home: {
    title: "Stego | Many agents. One workspace.",
    description:
      "Use Claude Code, Codex, Antigravity, Grok Build, and other coding agents in one workspace on your own computer. Lead a team of bots through one chat, keep going when an account is used up, and see what was done.",
    heroTitle: ["Many agents.", "One workspace."],
    heroSub: [
      "Use Claude Code, Codex, Antigravity, and Grok Build together.",
      "Code yourself, or hand the work to a team of bots.",
    ],
    heroPrimary: "Download Stego",
    heroSecondary: "See the app",
    friends: {
      hint: "Tap a bot to say hello",
      mochi: { action: "Wake Mochi", reply: "Mochi: I’m awake!" },
      stego: { action: "Say hello to Stego", reply: "Stego: What shall we build?" },
      pico: { action: "Say hello to Pico", reply: "Pico: I’ll take a look!" },
    },
    pauseMotion: "Pause motion",
    playMotion: "Play motion",
    providersAria: "Agents Stego brings together",
    tour: {
      title: "Take a look around",
      intro: "Real screens of the released app. Pick a bot to change the picture.",
      zoom: "Full size",
      note: "Captured in Stego v0.19.0. The projects, conversations, and test results are made up.",
      scenes: {
        chart: {
          label: "Org chart",
          caption:
            "One master for every project, one captain for each, and their bots below. Every bot can run on a different AI. Drag a card to move a bot.",
          alt: "The org chart: one master, three captains, and six bots, each card with the AI it uses",
        },
        chat: {
          label: "Chat",
          caption:
            "Tell the master what you want. It brings you the results in its own voice, and shows plans to approve and teams at work below the chat.",
          alt: "The master reports a fixed coupon bug, with a plan to approve and a swarm at work below",
        },
        swarm: {
          label: "Live swarm",
          caption:
            "A team works in one folder and writes to each other. The graph shows who works, who waits, and who talks with whom.",
          alt: "The graph of a live swarm: a captain, three builders, two checkers, and a message between two of them",
        },
        code: {
          label: "Code",
          caption:
            "Code with an agent yourself. The task list stays beside the conversation, with the branch and the changed lines below it.",
          alt: "A coding thread with its task list beside it, three of five steps done",
        },
        record: {
          label: "Work record",
          caption:
            "Everything you asked for, in one checklist: how far it is, what came of it, and the way back to the conversation.",
          alt: "The work record with what goes on now, what is done, and one entry in full",
        },
        characters: {
          label: "Characters",
          caption:
            "Give each bot one of 21 felt characters. Its face changes while it works and when it waits for your approval.",
          alt: "The walking dinosaur and 21 choices in the character picker",
        },
      },
    },
    demo: {
      title: "What happens at a usage limit?",
      sub: "An example with two Claude accounts and one Codex account.",
      note: "There is nothing to set up. To switch it off, go to Settings → Threads → Usage limits. To decide the order yourself, make account pools and fallback chains.",
      playLabel: "Play",
      pauseLabel: "Pause",
      activeText: "working",
      waitingText: "ready",
      exhaustedText: "used up",
      poolLabel: "Accounts",
      steps: [
        {
          label: "Claude A does the work",
          title: "A thread stays on its account",
          caption:
            "New messages go to the same account every time, so the provider’s prompt cache stays useful.",
          status: "Claude A is working",
        },
        {
          label: "Claude A is used up",
          title: "Claude B goes on with the same model",
          caption:
            "Stego first looks for another of your accounts with the same model. The session can often go on as it is.",
          status: "Claude A is used up. Claude B goes on.",
        },
        {
          label: "Both Claude accounts are used up",
          title: "Codex reads the conversation and goes on",
          caption:
            "The next AI gets the conversation so far as text, and a line in the thread says why it moved. When every account is full, the thread goes on at the first reset.",
          status: "Codex A goes on with the conversation.",
        },
      ],
    },
    features: {
      title: "What you can do with Stego",
      sub: "The user guide explains each of these step by step.",
      guide: "Open the user guide",
      groups: [
        {
          name: "Bots that work as a team",
          items: [
            {
              name: "Master and captains",
              body: "Tell one master what you want. It gives the work to the captain of that project, who gives the parts to the bots below.",
            },
            {
              name: "Live swarms",
              body: "Up to 16 agents work toward one goal in the same folder. They ask and answer on one board, and you can step in at any time.",
            },
            {
              name: "Memory and a voice",
              body: "What a bot wants to remember waits for your approval, and you can take it back. It brings you news in its own voice.",
            },
          ],
        },
        {
          name: "Work you can check",
          items: [
            {
              name: "Playbook",
              body: "Every AI works in the same order. Small jobs are done right away, larger ones get a goal, a task list, and a check. If nothing ran after the last code edit, the agent goes back once.",
            },
            {
              name: "Work record",
              body: "What you asked for, how far it is, and what came of it, in one checklist. Links you shared stay with the reason you shared them.",
            },
            {
              name: "Work rules",
              body: "Say “from now on”, and a card asks whether to keep it as a rule. You also choose how much an agent asks before it starts.",
            },
          ],
        },
        {
          name: "More from one message",
          items: [
            {
              name: "Several AIs at once",
              body: "Write who does which part. Each part goes to exactly that AI, and you get one answer.",
            },
            {
              name: "Pictures and short videos",
              body: "Agents draw the pictures a page needs with the ChatGPT plan you use in Codex, and make short silent videos on your computer.",
            },
            {
              name: "Commands of its own",
              body: "/stgswarm, /stgplan, /stgreview, and /stggrill-me stand beside the commands your AI already has.",
            },
          ],
        },
        {
          name: "Your accounts, your computer",
          items: [
            {
              name: "Usage before you start",
              body: "See how much of each account’s limit is used before a long job, not after it stopped.",
            },
            {
              name: "From another device",
              body: "Go on with the same threads in the browser of another computer or your phone. You switch on network access first.",
            },
            {
              name: "Runs on your computer",
              body: "Your code and messages go straight from your computer to the AI you chose. Stego is open source under the MIT license.",
            },
          ],
        },
      ],
    },
    performance: {
      title: "How much faster it got",
      sub: "Median times before and after each change, on one Windows 11 PC (Intel i7-13700), with made-up conversations and copies of repositories. Your numbers will differ.",
      before: "Before",
      after: "After",
      legend: "“Before” is always the full length. The shorter the blue bar, the faster.",
      seconds: "{n} s",
      source: "How it was measured",
      highlights: {
        growingAnswer: "for each update while a long answer with file links grows",
        toolServers: "until a Claude thread with 8 slow tool servers goes on",
        savePoint: "for the save point after an answer, with 3 untouched repositories",
      },
      groups: {
        app: "In the app",
        conversations: "Long conversations",
        git: "Git",
        rust: "Rust core",
      },
      rows: {
        growingAnswer: {
          label: "Each update while a 100 KB answer with many file links grows",
          detail:
            "The real message component with production React in a headless browser. A 10 KB answer went from 6.1 to 1.3 ms. Plain paragraphs were fast before and stay the same.",
        },
        openConversation: {
          label: "Opening a long conversation until you can read it",
          detail:
            "Short conversations went from 122 to 61 ms. If the mouse rests on a conversation for a moment first, the app has loaded it already, and nothing changes.",
        },
        toolServers: {
          label: "Going on with a Claude thread that has 8 slow local tool servers",
          detail:
            "Test servers that need 2 seconds to start, until the first request goes out. With 3 servers or fewer, or with fewer than 8 processors, nothing changes.",
        },
        firstVisit: {
          label: "First visit from another device’s browser, 40 ms away",
          detail:
            "Five visits over a connection with 40 ms of delay. The first start on the same PC stays the same.",
        },
        afterAnswer: {
          label: "What Stego reads after each answer in a 3,000-turn conversation",
          detail:
            "The first read from the disk. When Windows already has the file in memory, it went from 66 to 3.2 ms. With 200 turns, from 40 to 15 ms.",
        },
        beforeWriting: {
          label: "The check before an agent writes to a 3,000-turn conversation",
          detail:
            "The first read from the disk. When Windows already has the file in memory, it went from 125 to 2.0 ms. With 200 turns, from 54 to 7.8 ms.",
        },
        handOver: {
          label: "Reading a 1,000-turn conversation to hand it to another account",
          detail:
            "A conversation of 109 MB. The server’s memory went from about 1 GB to 0.37 GB. Handing over only the last 30 to 50 turns is not faster.",
        },
        savePoint: {
          label: "The save point after an answer, in a project with 3 untouched repositories",
          detail:
            "Git started 22 programs before and starts 11 now. A new project without commits went from 2.7 to 0.4 s. When an answer undoes every change, it takes 0.2 to 0.4 s longer.",
        },
        manyPacks: {
          label: "The same, in a repository with 625 Git packs",
          detail:
            "Stego adds one index file and leaves the packs as they are. With fewer packs the gain is smaller.",
        },
        changedFiles: {
          label: "Changed files and line counts in a repository with 35,816 files",
          detail:
            "With three changed files. A repository with 230 files went from 465 to 163 ms. With a new file as well, the large one went from 1.5 to 1.0 s.",
        },
        knownRepositories: {
          label: "Checking 8 known repositories again",
          detail:
            "It started 24 Git programs before and starts none now. The first check after Stego starts takes as long as before.",
        },
        claudeHistory: {
          label: "Reading 52 MiB of Claude history for the usage page",
          detail:
            "Made-up history, median of three runs after a warm-up. The results are the same to the last byte.",
        },
        codexHistory: {
          label: "The same for Codex",
          detail:
            "Made-up history of 51 MiB, median of three runs after a warm-up. The results are the same to the last byte.",
        },
        terminal: {
          label: "Until terminal output shows",
          detail: "The Rust part also takes 64–79% off the main thread’s CPU time in heavy turns.",
        },
      },
    },
    news: {
      title: "What’s new",
      sub: "Every version since v0.3. A version number opens its release notes.",
      older: "Show older versions",
      all: "All releases",
    },
    install: {
      title: "Download Stego",
      sub: "Get the desktop app, set up a server with one line, or build from source.",
      appTitle: "Desktop app",
      appBody: "Once installed, it finds new versions by itself.",
      notes: [
        "Debian and Ubuntu can also use the .deb file.",
        "The Windows installer is not signed yet, so Windows may warn you when you open it. You can check your file against SHA256SUMS.",
        "There are no files for macOS, ARM, and phones yet. Build from source there.",
      ],
      allFiles: "All files of this version",
      cliTitle: "Server and command line",
      cliBody:
        "For a server, or for Stego in a browser without the desktop app. It needs no Node and no compiler. Start it with `stego`, update it with `stego update`.",
      cliGuide: "All commands",
      sourceTitle: "Run from source",
      sourceBody:
        "Any empty folder works as the home directory. You need Git, Vite+ (it brings Node and pnpm), and Rust.",
      architecture: "Read the architecture",
      copy: "Copy",
      copied: "Copied",
      copyFailed: "Copy failed. Select the text yourself",
    },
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
      noteFallback: "There is no file for this device yet. You can build Stego from source.",
      noteError: "Could not check the latest release. Check GitHub for downloads.",
      directDownload: "Download",
      releasesPage: "Releases page",
      unavailable: "View releases list",
    },
    license: {
      title: "Open source and licensing",
      paragraphs: [
        "Stego is an independent project built on T3 Code, which is released under the MIT license. Original copyright and license notices are preserved, and the project is not affiliated with or sponsored by T3 Tools, Inc.",
        "The MIT license applies to the source code. The Stego name and the pixel stegosaurus are trademarks of this project.",
      ],
      signoff: "The Stego maintainers",
      signoffRole: "community fork · MIT source",
      notice: "Read NOTICE.md",
      mit: "Read the MIT license",
    },
  },
};

type Widen<T> = T extends string
  ? string
  : T extends ReadonlyArray<infer Item>
    ? ReadonlyArray<Widen<Item>>
    : { readonly [Key in keyof T]: Widen<T[Key]> };

export type Messages = Widen<typeof en>;
