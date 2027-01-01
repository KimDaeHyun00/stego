import type { Messages } from "./en";

export const zh: Messages = {
  layout: {
    defaultTitle: "Stego",
    defaultDescription:
      "Stego 是你自己电脑上的工作区，把 Claude Code、Codex、Antigravity、Grok Build 等编程智能体集中在一处使用。你可以直接和智能体一起写代码，也可以把任务交给一支机器人团队。某个账户的用量用完后，另一个账户会接着做下去。",
    socialImageAlt: "星空下的 Stego 和六个毛毡机器人",
    homeLabel: "Stego 首页",
    language: "语言",
    mitLicensed: "MIT 许可",
    unofficialFork: "T3 Code 的独立分支",
    navTour: "看看界面",
    navLimits: "用量限制",
    navFeatures: "功能",
    navPerformance: "性能",
    navNews: "新内容",
    navInstall: "下载",
    navLicense: "许可证",
    navMenu: "菜单",
    github: "GitHub",
    footerGuide: "用户指南",
    footerReleases: "发布版本",
    footerArchitecture: "架构",
    footerBrand: "品牌",
    footerTagline: "独立开发，社区维护，核心始终开放。",
  },
  home: {
    title: "Stego | 众多智能体，一个工作台。",
    description:
      "Stego 是你自己电脑上的工作区，把 Claude Code、Codex、Antigravity、Grok Build 等集中在一处使用。用一个对话带领机器人团队，用量用完也能继续，并且看得到做了什么。",
    heroTitle: ["众多智能体，", "一个工作台。"],
    heroSub: [
      "在同一个地方使用 Claude Code、Codex、Antigravity 和 Grok Build。",
      "自己写代码，或者交给一支机器人团队。",
    ],
    heroPrimary: "下载 Stego",
    heroSecondary: "看看界面",
    friends: {
      hint: "点按机器人打个招呼",
      mochi: { action: "叫醒莫奇", reply: "莫奇：我没睡着！" },
      stego: { action: "向 Stego 问好", reply: "Stego：今天做点什么好呢？" },
      pico: { action: "向 Pico 问好", reply: "Pico：我来看看！" },
    },
    pauseMotion: "暂停动画",
    playMotion: "播放动画",
    providersAria: "Stego 集中在一处的智能体",
    tour: {
      title: "看看 Stego 的样子",
      intro: "这些是已发布应用的真实画面。点一个机器人，就会换一张图。",
      zoom: "查看大图",
      note: "截取自 Stego v0.19.0。项目、对话和测试结果均为示例。",
      scenes: {
        chart: {
          label: "组织架构图",
          caption:
            "一个主控负责所有项目，每个项目有一位队长，下面是机器人。每个机器人都可以用不同的 AI，拖动卡片就能调整位置。",
          alt: "组织架构图：一个主控、三位队长和六个机器人，每张卡片都写着所用的 AI",
        },
        chat: {
          label: "对话",
          caption:
            "把要做的事告诉主控。它会用自己的口吻告诉你结果，等待批准的计划和正在工作的团队都显示在对话下方。",
          alt: "主控报告优惠券问题已修好，下面是等待批准的计划和正在工作的集群",
        },
        swarm: {
          label: "实时集群",
          caption:
            "一支团队在同一个文件夹里工作，互相提问和回答。关系图会显示谁在工作、谁在等待、谁在和谁交流。",
          alt: "集群关系图：队长下面有三个负责制作的机器人和两个负责检查的机器人，其中两个正在交流",
        },
        code: {
          label: "代码",
          caption:
            "你也可以直接和智能体一起写代码。任务列表就在对话旁边，下面能看到分支和改动的行数。",
          alt: "编程会话，旁边的任务列表显示五步中已完成三步",
        },
        record: {
          label: "工作记录",
          caption:
            "你交代的事都集中在一张清单里。可以看到做到哪里、结果如何，也能马上回到那段对话。",
          alt: "工作记录：正在进行的任务、已完成的任务，以及展开的一条详细记录",
        },
        characters: {
          label: "角色",
          caption: "从 21 个毛毡角色里为每个机器人选一个。工作时和等待批准时，它的表情会变化。",
          alt: "角色选择器中行走的恐龙预览和 21 个选项",
        },
      },
    },
    demo: {
      title: "用量用完了会怎样？",
      sub: "这是连接了两个 Claude 账户和一个 Codex 账户的例子。",
      note: "不需要任何设置。想关闭它，请打开设置 → 会话 → 用量限制。想自己决定顺序，请设置账户池和自动切换链。",
      playLabel: "播放",
      pauseLabel: "暂停",
      activeText: "工作中",
      waitingText: "待命",
      exhaustedText: "已用完",
      poolLabel: "账户",
      steps: [
        {
          label: "Claude A 在工作",
          title: "会话会留在原来的账户上",
          caption: "新消息也会发到同一个账户，因此可以继续使用提供方的提示词缓存。",
          status: "Claude A 正在工作",
        },
        {
          label: "Claude A 用完时",
          title: "Claude B 用同一个模型接着做",
          caption: "Stego 先找你能用同一模型的其他账户。通常可以直接继续原来的会话。",
          status: "Claude A 已用完，Claude B 正在工作",
        },
        {
          label: "Claude 账户全部用完时",
          title: "Codex 读完对话后接着做",
          caption:
            "下一个 AI 会以文字形式收到此前的对话，会话里会留下一行，说明为什么换。所有账户都用完时，会在最早恢复的时刻继续。",
          status: "Codex A 接着这段对话继续",
        },
      ],
    },
    features: {
      title: "Stego 能做什么",
      sub: "每一项的用法都写在用户指南（英文）里。",
      guide: "打开用户指南",
      groups: [
        {
          name: "协同工作的机器人",
          items: [
            {
              name: "主控和队长",
              body: "把要做的事告诉一个主控。它会交给对应项目的队长，队长再分给下面的机器人。",
            },
            {
              name: "实时集群",
              body: "最多 16 个成员为同一个目标在同一个文件夹里一起工作。它们在消息板上互相提问和回答，你可以随时加入。",
            },
            {
              name: "记忆和口吻",
              body: "机器人想记住的内容要经你批准才会保存，之后也可以撤销。它会用自己的口吻告诉你消息。",
            },
          ],
        },
        {
          name: "可以核对的工作",
          items: [
            {
              name: "工作规程",
              body: "每个 AI 都按同样的顺序工作。小任务马上做完，更大的任务先定好目标和任务清单，做完后验证。如果改完代码后什么都没运行，就会退回一次。",
            },
            {
              name: "工作记录",
              body: "你交代的事、进度和结果都集中在一张清单里。你发过的链接也会保留，并写明当时为什么发。",
            },
            {
              name: "工作规则",
              body: "说一句“以后都”，就会出现一张卡片，问你以后是否都这样做。你还可以选择智能体开工前要问多少问题。",
            },
          ],
        },
        {
          name: "一条消息，做更多的事",
          items: [
            {
              name: "同时交给多个 AI",
              body: "写清楚谁做什么。每件事都由你指定的 AI 来做，最后合成一个回答。",
            },
            {
              name: "图片和短视频",
              body: "页面需要的图片用你在 Codex 中使用的 ChatGPT 套餐来画，无声短视频在你的电脑上制作。",
            },
            {
              name: "Stego 自己的命令",
              body: "/stgswarm、\u200b/stgplan、\u200b/stgreview 和 /stggrill-me 可以与各个 AI 原有的命令一起使用。",
            },
          ],
        },
        {
          name: "你的账户，你的电脑",
          items: [
            {
              name: "开始前先看用量",
              body: "在开始长任务之前，而不是停下之后，就能看到每个账户的限额用了多少。",
            },
            {
              name: "换一台设备也行",
              body: "在另一台电脑或手机的浏览器里继续同样的会话。请先打开网络访问。",
            },
            {
              name: "在自己的电脑上运行",
              body: "代码和消息从你的电脑直接发给你选择的 AI。Stego 是采用 MIT 许可证的开源软件。",
            },
          ],
        },
      ],
    },
    performance: {
      title: "快了多少",
      sub: "以下是在一台 Windows 11 电脑（Intel i7-13700）上，每次改动前后测得的中位数。测试使用虚构的对话和仓库副本。换一台电脑，数值会不同。",
      before: "之前",
      after: "之后",
      legend: "“之前”总是一条满格的长条。蓝色长条越短，说明变得越快。",
      seconds: "{n} 秒",
      source: "查看测量方法",
      highlights: {
        growingAnswer: "含有大量文件链接的\u200b长回答变长时，每次更新",
        toolServers: "继续 Claude 会话，带 8 个启动较慢的工具服务器",
        savePoint: "有 3 个未改动的仓库时，回答后保存还原点",
      },
      groups: {
        app: "应用界面",
        conversations: "长对话",
        git: "Git",
        rust: "移到 Rust 的部分",
      },
      rows: {
        growingAnswer: {
          label: "含有大量文件链接的 100 KB 回答变长时，每次更新",
          detail:
            "用正式版 React 构建真实的消息组件，在无界面浏览器中测量。10 KB 的回答从 6.1 ms 降到 1.3 ms。普通段落原本就很快，没有变化。",
        },
        openConversation: {
          label: "打开一段长对话，直到可以阅读",
          detail:
            "短对话从 122 ms 降到 61 ms。如果先把鼠标在对话上停一会儿再点，应用已经提前加载好，所以没有差别。",
        },
        toolServers: {
          label: "继续 Claude 会话，带 8 个启动较慢的本地工具服务器",
          detail:
            "使用启动需要 2 秒的测试服务器，测量到发出第一个请求为止。服务器不超过 3 个，或处理器少于 8 个时，没有变化。",
        },
        firstVisit: {
          label: "从延迟 40 ms 的另一台设备的浏览器首次打开",
          detail: "在延迟 40 ms 的连接上各打开五次。在同一台电脑上首次启动的时间没有变化。",
        },
        afterAnswer: {
          label: "在 3,000 轮的对话中，每次回答结束后的读取",
          detail:
            "这是从磁盘第一次读取的数值。如果 Windows 已经把文件放在内存里，则从 66 ms 降到 3.2 ms。200 轮的对话从 40 ms 降到 15 ms。",
        },
        beforeWriting: {
          label: "智能体向 3,000 轮的对话发送消息前的检查",
          detail:
            "这是从磁盘第一次读取的数值。如果 Windows 已经把文件放在内存里，则从 125 ms 降到 2.0 ms。200 轮的对话从 54 ms 降到 7.8 ms。",
        },
        handOver: {
          label: "为了交给另一个账户而读取 1,000 轮的对话",
          detail:
            "这段对话有 109 MB。服务器内存从约 1 GB 降到 0.37 GB。只交接最后 30 到 50 轮时不会变快。",
        },
        savePoint: {
          label: "回答结束后保存还原点，项目中有 3 个未改动的仓库",
          detail:
            "启动 Git 的次数从 22 次减少到 11 次。还没有提交的新项目从 2.7 秒降到 0.4 秒。如果一次回答撤销了所有改动，会多花 0.2 到 0.4 秒。",
        },
        manyPacks: {
          label: "同样的操作，仓库里积累了 625 个 Git 包文件",
          detail: "Stego 只增加一个索引文件，不会改动包文件。包文件越少，节省的时间也越少。",
        },
        changedFiles: {
          label: "读取改动的文件和行数，仓库有 35,816 个文件",
          detail:
            "改动了三个文件时的数值。230 个文件的仓库从 465 ms 降到 163 ms。如果还有新文件，大仓库从 1.5 秒降到 1.0 秒。",
        },
        knownRepositories: {
          label: "再次检查 8 个已知的仓库",
          detail: "启动 Git 的次数从 24 次降到 0 次。启动 Stego 后第一次检查的时间没有变化。",
        },
        claudeHistory: {
          label: "为用量页面读取 52 MiB 的 Claude 记录",
          detail: "使用虚构的记录，预热一次后测三次取中位数。结果逐字节相同。",
        },
        codexHistory: {
          label: "同样的操作，Codex 记录",
          detail: "使用 51 MiB 的虚构记录，预热一次后测三次取中位数。结果逐字节相同。",
        },
        terminal: {
          label: "直到终端输出显示出来",
          detail: "在处理繁重的回答时，主线程的 CPU 占用也减少了 64–79%。",
        },
      },
    },
    news: {
      title: "新内容",
      sub: "这里有 v0.3 之后的所有版本。点版本号可以打开发布说明。",
      older: "查看更早的版本",
      all: "所有版本",
    },
    install: {
      title: "下载 Stego",
      sub: "下载桌面应用，用一行命令装到服务器上，或从源代码构建。",
      appTitle: "桌面应用",
      appBody: "安装一次后，应用会自己发现新版本。",
      notes: [
        "Debian 和 Ubuntu 也可以使用 .deb 文件。",
        "Windows 安装程序还没有签名，打开时可能会出现警告。你可以用 SHA256SUMS 核对文件。",
        "目前还没有适用于 macOS、ARM 和手机的文件，这些平台请从源代码构建。",
      ],
      allFiles: "此版本的所有文件",
      cliTitle: "服务器和命令行",
      cliBody:
        "适合在服务器上使用，或不装桌面应用、直接用浏览器时安装。不需要 Node，也不需要编译器。启动用 `stego`，更新用 `stego update`。",
      cliGuide: "全部命令（英文）",
      sourceTitle: "从源代码运行",
      sourceBody:
        "主目录可以是任意一个空文件夹。你需要 Git、Vite+（会一并准备 Node 和 pnpm）以及 Rust。",
      architecture: "阅读架构文档",
      copy: "复制",
      copied: "已复制",
      copyFailed: "复制失败，请手动选择复制",
    },
    download: {
      generic: "下载 Stego",
      windows: "下载 Windows 版",
      windowsArch: "下载 Windows 版（{arch}）",
      macos: "下载 macOS 版",
      macosArch: "下载 macOS 版（{arch}）",
      linux: "下载 Linux 版",
      linuxArch: "下载 Linux 版（{arch}）",
      viewReleases: "查看发布",
      notePending: "可在 GitHub 上查看最新发布。",
      noteDirect: "{version} · 直接下载",
      noteFallback: "目前还没有适合此设备的文件。你可以从源代码构建。",
      noteError: "无法获取最新版本。请在 GitHub 上查看。",
      directDownload: "下载",
      releasesPage: "发布页面",
      unavailable: "查看发布列表",
    },
    license: {
      title: "开源与许可",
      paragraphs: [
        "Stego 是以 MIT 许可证发布的 T3 Code 为基础的独立项目。原有的版权和许可声明完整保留，本项目与 T3 Tools, Inc. 没有关联，也未获得其赞助。",
        "MIT 许可证适用于源代码。Stego 名称和像素剑龙是本项目的商标。",
      ],
      signoff: "Stego maintainers",
      signoffRole: "社区分支 · MIT 源码",
      notice: "阅读 NOTICE.md",
      mit: "阅读 MIT 许可证",
    },
  },
};
