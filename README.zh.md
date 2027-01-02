<p align="center">
  <img src="./assets/brand/bots-banner.webp" alt="星空下的 Stego 与六个毛毡机器人" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.ko.md">한국어</a> | <a href="./README.ja.md">日本語</a> | 中文
</p>

<p align="center">
  <a href="./LICENSE"><img alt="许可证: MIT" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <a href="https://github.com/KimDaeHyun00/stego/releases"><img alt="最新版本" src="https://img.shields.io/github/v/release/KimDaeHyun00/stego?color=346bf1" /></a>
  <img alt="核心: Rust + TypeScript" src="https://img.shields.io/badge/core-Rust%20%2B%20TypeScript-4f7cff.svg" />
</p>

# Stego

**Stego 是你自己电脑上的工作区，把 Claude Code、Codex、Antigravity、Grok Build、OpenCode 等编程智能体集中在一处使用。** 你可以直接和智能体一起写代码，也可以把任务交给一支机器人团队。某个账户的用量用完后，另一个账户会接着做下去。

[主页](https://kimdaehyun00.github.io/stego/zh/) · [下载](https://github.com/KimDaeHyun00/stego/releases/latest) · [用户指南（英文）](./docs/user/README.md) · [v0.3 以来的变化](#v03-以来的变化)

![组织架构图：一个主控、三个队长和下面的机器人，各自使用不同的 AI](./apps/marketing/public/bots/zh/chart.webp)

_这是 Stego v0.19.0 的真实界面。项目、对话和测试结果均为示例。_

> Stego 源自以 MIT 许可证发布的 T3 Code，是由社区维护的独立分叉。它不隶属于 T3 Tools, Inc.，也未获得其认可。请参阅 [NOTICE.md](./NOTICE.md) 和 [TRADEMARK.md](./TRADEMARK.md)。

## 能做什么

### 用量用完也不会停下

会话或机器人的任务碰到用量限制时，不需要任何设置就会自动继续。Stego 先找能用同一模型的其他账户，没有的话就用你设定的备用模型，然后再找其他模型和其他 AI。

- 换到其他 AI 时，它会以文字形式读到此前的对话。会话里会留下一行，说明从哪里换到哪里、为什么换。
- 所有账户都用完时，会话会在最早恢复的时刻继续。机器人的任务则会结束，并告诉你什么时候恢复。
- 按用量计费的账户不会被自动选中。
- 想关闭它，请打开 **设置 → 会话 → 用量限制**。想自己决定顺序，请设置[账户池与自动切换链](#账户池与自动切换链)。

### 用一个对话带领整个团队

- **一个主控，每个项目一位队长。** 把要做的事告诉主控，它会交给对应项目的队长，队长再分给下面的机器人。每个机器人都可以用不同的 AI，在组织架构图里拖动卡片就能调整位置。
- **实时集群。** 在队长的对话里输入 `/stgswarm` 和目标，一支团队就会在同一个文件夹里一起工作。最多可以有 16 个成员同时工作，它们在同一个消息板上互相提问和回答。你可以看到谁在和谁交流，给任何成员发消息，也可以暂停。
- **有记忆、有自己口吻的机器人。** 机器人想记住或学习的内容，要经你批准才会保存，之后也可以撤销。它会用自己的口吻告诉你消息。共有 21 个毛毡角色可选。

<a href="./apps/marketing/public/bots/zh/chat.webp"><img src="./apps/marketing/public/bots/zh/chat.webp" width="49%" alt="主控报告优惠券问题已修好，下面是等待批准的计划和正在工作的集群" /></a> <a href="./apps/marketing/public/bots/zh/swarm.webp"><img src="./apps/marketing/public/bots/zh/swarm.webp" width="49%" alt="集群关系图：谁在工作、谁在等待、谁在和谁交流" /></a>

### 看得到做了什么、有没有验证

- **工作规程。** 无论用哪个 AI，都按同样的顺序工作。小任务马上做完；普通任务先定好目标和任务清单，做完后验证；大任务如果还连接了其他 AI，会再检查一遍。如果改完代码后什么都没运行就结束，Stego 会退回一次，让它去验证。默认开启，可以在 **设置 → 实验功能** 中关闭。目前已知的情况是：在练习项目里做了 170 次对比，小任务没有明显变慢，但还没有证据表明结果会变得更好。
- **工作记录。** 你交代的事、进度和结果都集中在一张清单里。你发过的链接也会保留，并写明当时为什么发。
- **工作规则。** 说一句“以后都先写测试”，就会出现一张卡片，问你以后是否都这样做。你还可以选择智能体开工前要问多少问题。

<a href="./apps/marketing/public/bots/zh/code.webp"><img src="./apps/marketing/public/bots/zh/code.webp" width="49%" alt="编程会话，旁边的任务列表显示五步中已完成三步" /></a> <a href="./apps/marketing/public/bots/zh/record.webp"><img src="./apps/marketing/public/bots/zh/record.webp" width="49%" alt="工作记录：正在进行的任务、已完成的任务，以及展开的一条详细记录" /></a>

### 一条消息，做更多的事

- **同时交给多个 AI。** “Antigravity 找出 README 里的错别字，Claude 用 Opus 整理测试清单。”每件事都由你指定的 AI 来做，最后合成一个回答。
- **图片和视频。** 页面需要的图片由你在 Codex 中登录的 ChatGPT 账户来画，使用该套餐的用量，不会另外收费。无声短视频直接在你的电脑上制作。
- **Stego 自己的命令。** `/stgswarm`、`/stgplan`、`/stgreview` 和 `/stggrill-me` 可以与各个 AI 原有的命令一起使用。
- **在对话旁打开文件和链接。** 图片、PDF 和网页会在对话旁边的面板中打开。

更多内容请看[用户指南（英文）](./docs/user/README.md)：[机器人](./docs/user/bots.md)、[实时集群](./docs/user/live-swarms.md)、[用量限制](./docs/user/usage.md#when-an-account-is-used-up)、[工作记录](./docs/user/work-record.md)、[工作规则](./docs/user/work-rules.md)。

## 有多快

以下是在一台 Windows 11 电脑（Intel i7-13700）上，每次改动前后测得的中位数。测试使用虚构的对话和仓库副本。点开链接可以看到测量方法、没有变快的情况和局限。换一台电脑，数值会不同。

| 耗时的操作                                              |   之前 |       之后 | 版本                                                      |
| ------------------------------------------------------- | -----: | ---------: | --------------------------------------------------------- |
| 含有大量文件链接的 100 KB 回答变长时，每次更新          | 121 ms | **5.4 ms** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/67)  |
| 打开一段长对话，直到可以阅读                            | 209 ms | **147 ms** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/72)  |
| 继续一个使用 8 个启动较慢的本地工具服务器的 Claude 会话 | 6.6 秒 | **2.5 秒** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/65)  |
| 从延迟 40 ms 的另一台设备的浏览器首次打开               | 1.5 秒 | **0.6 秒** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/85)  |
| 在 3,000 轮的对话中，每次回答结束后的读取               | 276 ms |  **13 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/112) |
| 智能体向 3,000 轮的对话发送消息前的检查                 | 524 ms | **7.3 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/113) |
| 为了交给另一个账户而读取 1,000 轮的对话                 | 1.1 秒 | **0.6 秒** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/118) |
| 回答结束后保存还原点，项目中有 3 个未改动的仓库         | 1.6 秒 | **0.7 秒** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/90)  |
| 同样的操作，仓库里积累了 625 个 Git 包文件              | 4.5 秒 | **2.6 秒** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/89)  |
| 在有 35,816 个文件的仓库中读取改动的文件和行数          | 1.3 秒 | **0.7 秒** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/92)  |
| 再次检查 8 个已知的仓库（Git 程序 24 个 → 0 个）        | 607 ms | **2.8 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/107) |
| Rust：为用量页面读取 52 MiB 的 Claude 记录              | 143 ms |  **25 ms** | [测量结果](./crates/transcript-scan/RESULTS.md)           |
| Rust：同样的操作，Codex 记录                            | 182 ms |  **31 ms** | [测量结果](./crates/transcript-scan/RESULTS.md)           |
| Rust：直到终端输出显示出来                              | 399 ms |  **91 ms** | [测量结果](./crates/provcore/RESULTS.md)                  |

在处理繁重的回答时，移到 Rust 的部分还让主线程的 CPU 占用减少了 64–79%。

## v0.3 以来的变化

| 版本                                                                                                                                    | 日期          | 新内容                                                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------ |
| [v0.20.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.20.0)                                                                   | 2027-01-02    | 能自己越过用量上限和失败、说停就停的机器人。输入框里的回复建议，与页面连成一体的右侧面板。                               |
| [v0.19.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.19.0)                                                                   | 2027-01-01    | 工作规程：每个 AI 都按同样的顺序工作，没有验证就结束会被退回一次。长对话和 Git 变快了。                                  |
| [v0.18.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.18.0)                                                                   | 2026-12-30    | 侧边栏与正文连成一体，详情卡片可以收起，机器人用自己的口吻汇报，以及迄今最大的一次提速。                                 |
| [v0.17.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.17.0)                                                                   | 2026-12-29    | 工作记录变成能看到结果的清单，任务列表显示在对话旁边，每个链接都写明发送的原因。                                         |
| [v0.16.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.16.0)                                                                   | 2026-12-29    | 工作记录、工作规则、开工前提问、短视频，以及减少多余代码的 [Ponytail](https://github.com/DietrichGebert/ponytail) 规则。 |
| [v0.15.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.15.0)                                                                   | 2026-12-27    | AI 和机器人自己画需要的图片。                                                                                            |
| [v0.14.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.14.0)                                                                   | 2026-12-27    | 没有账户池，用量用完时也会由其他账户接着做。磨砂玻璃般的侧边栏，以及显示电脑忙碌程度的一行。                             |
| [v0.13.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.13.0)                                                                   | 2026-12-26    | 项目记忆：以前的决定和失败会带入新的对话。长对话占用的内存减少了。                                                       |
| [v0.12.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.12.0)                                                                   | 2026-12-26    | 主控用一张卡片提出整支团队，机器人通过 `SOUL.md` 成为专家。一条消息可以分给多个 AI。命令以 `/stg` 开头。                 |
| [v0.11.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.11.0)                                                                   | 2026-12-24    | 一个主控带领所有项目，每个项目有自己的队长。按项目排列的侧边栏、右键菜单、新的应用图标。                                 |
| [v0.10.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.10.0)                                                                   | 2026-12-24    | 带有消息板和关系图的实时集群。输入框的 **+** 菜单。                                                                      |
| [v0.7.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.7.0)–[v0.8.1](https://github.com/KimDaeHyun00/stego/releases/tag/v0.8.1) | 2026-12-23–24 | 重新设计的机器人界面、会动的状态标记、地平线背景、新的加载画面。                                                         |
| [v0.4.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.4.0)–[v0.6.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.6.0) | 2026-12-20–22 | 能互相分派任务的机器人、例行任务、集中管理所有 AI 账户的页面、按提供方排列的模型选择器。                                 |

所有版本都在[发布列表](https://github.com/KimDaeHyun00/stego/releases)中。

## 账户池与自动切换链

没有它们，用量用完时也会由其他账户接着做。想自己决定顺序时再设置。

- **账户池。** 在设置中点一下，就能把同一提供方的多个账户合在一起。会话会留在原来的账户上，继续使用提供方的提示词缓存，只有该账户用完时才会换。下一个账户的选择方式可以是 `leastUsed`、`earliestReset`、`roundRobin` 或 `priority`。
- **自动切换链。** 这是账户池和账户的先后顺序，例如 **Claude 池 → Codex 池 → Antigravity**。只有前一个用完时才会换到下一个，重复的会跳过，每次切换都会显示在会话里。
- **一起带过去的内容。** 同一提供方的账户之间，通常可以直接恢复原来的会话。如果不行，下一个智能体会读取此前的对话，并为此消耗相应的 token。

Stego 不会替你创建账户，不会绕过提供方的用量规则，也不会隐瞒正在使用哪个账户。

## 架构

```mermaid
flowchart LR
  Web["Web 客户端"] --> Server["Node 控制平面服务器"]
  Desktop["桌面壳<br/>目前为 Electron · Tauri v2 正在开发"] --> Server
  Mobile["移动客户端"] --> Server
  Server --> Orchestrator["事件溯源编排器"]
  Server --> Bots["主控、队长、机器人<br/>实时集群"]
  Bots --> Orchestrator
  Orchestrator --> Poold["stego-poold<br/>Rust 边车进程"]
  Poold --> Selection["按用量选择账户<br/>会话固定 + 冷却"]
  Poold --> Scanner["并行的对话记录扫描器"]
  Orchestrator --> Chains["用量用完时的接续<br/>账户池与自动切换链"]
  Orchestrator --> Claude["Claude Code"]
  Orchestrator --> Codex["Codex"]
  Orchestrator --> Others["Antigravity · Grok Build · OpenCode<br/>Kiro · Pi · Muse Code · fx · ACP 智能体"]
```

产品的核心是 TypeScript 服务器，负责提供方的生命周期、存储、身份验证、远程访问和客户端同步。Rust 只用在边界清楚、效果可以测量的地方：`stego-poold` 负责选择账户和读取用量记录。`packages/contracts` 定义了通信协议，因此 Web、桌面和移动端可以各自发展，而不必分叉协议。

当前的边界和迁移计划请看 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

## 安装

### 下载

| 系统           | [最新版本](https://github.com/KimDaeHyun00/stego/releases/latest)中的文件       |
| -------------- | ------------------------------------------------------------------------------- |
| Windows x64    | `Stego-<版本>-x64.exe`                                                          |
| Linux x64      | `Stego-x86_64.AppImage`。Debian 和 Ubuntu 也可以使用 `Stego-<版本>-amd64.deb`。 |
| 服务器和命令行 | `stego-<版本>-win32-x64.zip`、`stego-<版本>-linux-x64.tar.gz`                   |

桌面应用会自己发现新版本。你至少需要一个智能体，欢迎页面可以安装 Claude Code、Codex 或 Antigravity，并引导你登录。

在服务器上使用，或者不装桌面应用、只用浏览器时，可以用一行命令安装 `stego`。不需要 Node，也不需要编译器，以后用 `stego update` 更新：

```sh
curl -fsSL https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts/install.sh | sh
# Windows PowerShell: irm https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts/install.ps1 | iex
```

Windows 安装程序还没有签名，打开时 Windows 可能会发出警告。你可以用发布页中的 `SHA256SUMS` 核对文件。目前还没有适用于 macOS、ARM 和手机的文件，这些平台请从源码构建。

### 从源码构建

你需要 Git、[Vite+](https://viteplus.dev/guide/)（`vp` 会准备正确版本的 Node）和 Rust stable。Rust 用于账户池守护进程、对话记录扫描器和原生辅助程序。

需要时先安装 Vite+：

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

获取仓库并运行开发构建：

```sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev
```

打开开发服务器输出的配对 URL。首次启动时会一并构建 `stego-poold`。单独构建请运行：

```sh
vp run build:pool-core
```

如果不想用开发服务器，而要使用打包好的本地服务器：

```sh
vp run build:desktop
node apps/server/dist/bin.mjs
```

发布版把这个程序作为 `stego` 命令提供。内部包的名称为 `@stego-dev/*`。

数据通常保存在 `~/.stego` 中。如需分开使用，请设置 `STEGO_HOME`。做实验时请使用单独的文件夹，不要让开发服务器连接到正在使用的数据文件夹。

## 文档

- [用户指南](./docs/user/README.md)：会话、机器人、提供方、远程访问和设置
- [架构](./docs/ARCHITECTURE.md)：控制平面、账户池守护进程、自动切换和桌面边界
- [开发指南](./docs/operations/00_development.md)：准备环境、端口、检查、开发服务器和本地构建
- [对话记录扫描器的测量结果](./crates/transcript-scan/RESULTS.md)：验证数据、测量方法、数值和局限
- [Tauri 桌面壳](./apps/desktop-tauri/README.md)：开发中的桌面壳目前能做和不能做的事
- [品牌指南](./docs/BRAND.md)：Stego 的标志、颜色和使用方法

## 社区与贡献

- **报告错误：** 请在[错误报告表单](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml)中附上最小的复现步骤和去除个人信息后的日志。
- **功能建议：** 在打开大型 PR 之前，请先提交[功能建议](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml)。
- **安全问题：** 请遵循[安全政策](./.github/SECURITY.md)，在维护者有时间回应之前，不要公开漏洞。
- **Pull request：** 一个 PR 只解决一个问题，写明验证结果，并在提交前运行 `vp run check:changed`。请先阅读[开发指南](./docs/operations/00_development.md)。

现在最有帮助的是可以复现的错误报告、实际测得的性能数据、文档修正和范围明确的修复。

## 许可证与来源

Stego 的源代码以 [MIT License](./LICENSE) 提供。原 T3 Code 的版权和许可声明完整保留在 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md) 中。Stego 是非官方项目，使用自己的名称和像素艺术品牌。与上游商标的边界请参阅 [TRADEMARK.md](./TRADEMARK.md)。
