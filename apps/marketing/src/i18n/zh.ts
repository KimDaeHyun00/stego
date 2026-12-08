import type { Messages } from "./en";

export const zh: Messages = {
  layout: {
    defaultTitle: "Stego",
    defaultDescription: "Stego 是面向多账号编程智能体的开源、Rust 加速控制中心。",
    socialImageAlt: "Stego：面向编程智能体的多账号控制中心，采用像素剑龙品牌视觉。",
    homeLabel: "Stego 首页",
    language: "语言",
    mitLicensed: "MIT 许可证",
    unofficialFork: "T3 Code 的独立分叉",
    navFeatures: "功能",
    navPerformance: "性能",
    navInstall: "安装",
    navLicense: "许可证",
    github: "GitHub",
    footerTagline: "独立维护、社区驱动，并始终坚持开放核心。",
  },
  home: {
    title: "Stego | 面向编程智能体的多账号控制中心",
    description:
      "在一个快速 GUI 中运行 Claude Code、Codex、Gemini 和终端原生智能体。具备配额感知账号池、跨提供商故障转移链，以及 Rust 驱动的本地性能。",
    heroEyebrow: "T3 Code 的独立 MIT 分叉",
    heroTitle: ["所有智能体账号。", "一个高速控制台。"],
    heroSub:
      "Stego 在配额感知账号池之上编排 Claude Code、Codex、Gemini 和终端原生智能体，并借助跨提供商故障转移链与 Rust 加速的本地核心，让工作持续前进。",
    heroProof: ["配额感知多账号池", "Claude → Codex → Gemini 故障转移", "MIT 开源"],
    download: {
      generic: "下载 Stego",
      windows: "下载 Windows 版",
      windowsArch: "下载 Windows 版（{arch}）",
      macos: "下载 macOS 版",
      macosArch: "下载 macOS 版（{arch}）",
      linux: "下载 Linux 版",
      linuxArch: "下载 Linux 版（{arch}）",
      viewReleases: "查看发布页",
      github: "在 GitHub 上点星",
      notePending: "桌面端打包仍在进行中。在首批构建产物发布前，按钮会诚实地打开 GitHub 发布页。",
      noteDirect: "{version} · 直接下载",
      noteFallback: "最新发布中还没有匹配的构建产物，将打开发布页。",
      noteError: "无法检查最新发布，将打开发布页。",
      allPlatforms: "全部平台",
      directDownload: "直接产物",
      releasesPage: "发布页",
      unavailable: "最新发布中尚无",
    },
    visual: {
      poolTitle: "Claude 账号池",
      poolCaption: "3 个隔离的官方 CLI 配置",
      accountOne: "工作账号 · 已用 42%",
      accountTwo: "个人账号 · 冷却至 14:00",
      accountThree: "备用账号 · 可用",
      chainTitle: "故障转移链",
      chainStepOne: "Claude 账号池耗尽",
      chainStepTwo: "Codex 带着上下文继续",
      chainStepThree: "Gemini 作为后备等待",
      rustLabel: "Rust 扫描路径",
      rustValue: "5.68–5.82×",
      rustCaption: "端到端使用量扫描",
    },
    featuresEyebrow: "为重度智能体用户打造",
    featuresTitle: "让速率限制无计可施的控制中心。",
    featuresSub:
      "Stego 保留经过验证的 T3 Code 编排核心，并围绕账号池、明确的 continuation 和接近原生速度的本地处理进一步打磨。",
    features: [
      {
        title: "多账号池",
        body: "一键即可把现有的 Claude Code、Codex 或 Gemini 配置纳入一个账号池。Stego 在隔离的官方 CLI home 中跟踪配额窗口、冷却时间、健康状态和线程亲和性，不提取凭据，也不转售 token。",
      },
      {
        title: "跨提供商故障转移链",
        body: "当某个提供商系列额度耗尽时，链条可以沿 Claude → Codex → Gemini 继续前进，并通过可携带的完整上下文 handoff 接续工作。时间线会解释每一次跳转，进行中的回合也不会被静默迁移。",
      },
      {
        title: "Rust 原生热路径",
        body: "转录扫描已经在 Rust 中运行。已记录的测量显示，M1 scan-cache 下推让 Claude 的使用量扫描端到端快 5.68 倍、Codex 快 5.82 倍，并将传输负载较此前的守护进程响应减少 82–90%；结果与 TypeScript 结果逐字节一致。",
      },
      {
        title: "更轻量的桌面方向",
        body: "Tauri v2 是桌面端的目标形态：围绕本地控制中心和 Rust 账号池守护进程的轻巧原生外壳。继承的 Electron 应用只保留为过渡期间的兼容层。",
      },
      {
        title: "保留所有形态",
        body: "目前 Web 是主要控制面，桌面与移动兼容性则继承自上游架构。本地、局域网和远程控制始终是一等能力，而不是事后补上的功能。",
      },
      {
        title: "开放核心",
        body: "从第一个提交开始就是 MIT。Stego 保留 T3 Code 的署名、记录分叉来源，也欢迎别人继续分叉。使用完整功能不需要任何托管锁定。",
      },
    ],
    performanceEyebrow: "靠测量，不靠感觉",
    performanceTitle: "在真正发热的路径上使用 Rust。",
    performanceSub:
      "第一项原生性能收益来自使用量/转录扫描路径：通过 M1 scan-cache 下推扫描符合提供商形态的 JSONL 会话，并与生产 TypeScript 读取路径进行端到端对比。",
    performanceScanBarLabels: {
      typescriptBaseline: "TypeScript 基线",
      claudeScanCache: "scan-cache 端到端 · Claude",
      codexScanCache: "scan-cache 端到端 · Codex",
    },
    performanceMetrics: [
      {
        value: "5.68×",
        label: "Claude 端到端加速",
        detail: "TypeScript 基线 142.8 ms → scan-cache 路径 25.1 ms",
      },
      {
        value: "5.82×",
        label: "Codex 端到端加速",
        detail: "TypeScript 基线 182.0 ms → scan-cache 路径 31.3 ms",
      },
      {
        value: "82–90%",
        label: "传输负载降低",
        detail: "compact scan-cache 行与此前 full-object 守护进程响应的对比",
      },
      {
        value: "byte-exact",
        label: "结果一致性",
        detail: "解码后的 scan-cache 行与 TypeScript 结果逐字节一致",
      },
    ],
    performanceNote:
      "基准测试说明：符合提供商形态的合成语料各约 52 MiB，搭载 i7-13700 的 Windows 机器，热身后三次计时取中位数。端到端指包含守护进程传输与 TypeScript 后处理的使用量/转录扫描路径。扫描引擎单独运行的微基准仍测得 Claude 并行扫描最高 11.31×、Codex 为 11.11×，峰值 RSS 在 Claude 和 Codex 上分别降低 7.16× 和 8.21×，但那些是仅衡量扫描环节的次要数字。这些数字代表方向性结果，不是跨平台保证。",
    performanceLink: "阅读基准测试说明",
    howEyebrow: "工作原理",
    howTitle: "先账号池，再故障链。没有魔法账号。",
    howSteps: [
      {
        title: "连接官方 CLI",
        body: "Claude Code、Codex 和 Gemini 账号始终留在各厂商管理的隔离 CLI home 中。Stego 只监督进程，不提取 token，也不复制凭据存储。",
      },
      {
        title: "一键创建账号池",
        body: "当存在两个或更多账号时，Stego 可以把它们组成账号池。可选择 least-used、earliest-reset、round-robin 或 priority 路由，并查看清晰的健康状态与冷却时间。",
      },
      {
        title: "用故障链接续提供商",
        body: "把账号池或单个账号按顺序编入故障转移链。额度耗尽时游标只向前移动，循环会被阻止，跨提供商 continuation 会带着上下文继续，而不是从头开始。",
      },
    ],
    installEyebrow: "运行它",
    installTitle: "发布包正在准备，源码已经可用。",
    installBody:
      "下载按钮已经能够理解真实的发布产物，但首个 Stego 桌面版发布仍在准备中。今天最诚实的运行方式是从仓库启动：",
    installCommands: [
      "git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git",
      "cd stego",
      "vp i",
      'vp run dev --home-dir "C:/path/to/.stego-dev-home"',
    ],
    installNote:
      "这是 Windows 快速开始示例；在 macOS 或 Linux 上可使用任何隔离的 Stego home 目录。需要 Git、通过 Vite+ 提供的 Node 与 pnpm，以及用于原生 crate 的 Rust。",
    installReleases: "关注发布",
    installArchitecture: "阅读架构文档",
    licenseEyebrow: "开放核心",
    licenseTitle: "MIT，以及诚实的署名。",
    licenseBody:
      "Stego 是基于 MIT 许可的 T3 Code 源代码打造的独立、社区维护分叉。原始版权和许可声明均已保留。Stego 与 T3 Tools, Inc. 无关联，也未获得其赞助或认可。",
    licensePoints: [
      "Stego 源代码树采用 MIT 许可证",
      "保留 T3 Code 原始版权和许可声明",
      "独立的像素剑龙品牌与清晰的商标边界",
    ],
    licenseCta: "阅读 NOTICE.md",
    licenseLicenseCta: "阅读 MIT 许可证",
    ctaTitle: "让每个智能体账号都投入工作。",
    ctaSub: "为仓库点星、关注首个打包发布，或今天就从源码运行 Stego。",
    ctaPrimary: "下载 Stego",
    ctaSecondary: "在 GitHub 上点星",
  },
};
