<p align="center">
  <img src="./assets/brand/bots-banner.webp" alt="星空下的 Stego 和六个毛毡机器人" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.ko.md">한국어</a> | <a href="./README.ja.md">日本語</a> | 中文
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <a href="https://github.com/KimDaeHyun00/stego/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/KimDaeHyun00/stego?color=346bf1" /></a>
  <img alt="Core: Rust + TypeScript" src="https://img.shields.io/badge/core-Rust%20%2B%20TypeScript-4f7cff.svg" />
</p>

# Stego

**Stego 是在同一个地方使用 Claude Code、Codex 和 Gemini CLI 的本地工作区。** 在 Code 中直接编码,或把任务交给机器人。配置账户池后,即使账户达到限额,线程也能在另一个可用账户上继续。

## 机器人工作区

向机器人提问"为什么关闭筛选面板后搜索框会失去焦点?",然后把这个问题变成任务。在运行前编辑计划,审查时还可以把移动端检查排入队列。

_截图来自 Stego 的实际界面，对话和测试结果均为示例。[Stego v0.3.0 发布说明](https://github.com/KimDaeHyun00/stego/releases/tag/v0.3.0)_

![Stego 正等待批准恢复搜索焦点的三步计划](./apps/marketing/public/bots/zh/plan.webp)

从 **21 个毛毡角色**中为机器人挑选形象。每个机器人都有自己的对话和任务队列。打开已完成的任务,可以重新查看改动内容和验证结果。

<a href="./apps/marketing/public/bots/zh/characters.webp"><img src="./apps/marketing/public/bots/zh/characters.webp" width="49%" alt="角色选择器中的行走恐龙与 21 个选项" /></a> <a href="./apps/marketing/public/bots/zh/results.webp"><img src="./apps/marketing/public/bots/zh/results.webp" width="49%" alt="Nemo 展示键盘和移动端测试结果" /></a>

[探索机器人](https://kimdaehyun00.github.io/stego/zh/#bots) · [对话](./apps/marketing/public/bots/zh/chat.webp) · [任务队列](./apps/marketing/public/bots/zh/queue.webp) · [历史记录](./apps/marketing/public/bots/zh/history.webp)

Stego 以 MIT 许可的 T3 Code 代码库为起点，现在是由社区维护的独立分叉，专注于配额感知编排、Rust 原生热路径，以及快速的多端控制平面。

> Stego 是非官方分叉，不隶属于 T3 Tools, Inc.，也未获得其认可。请参阅 [NOTICE.md](./NOTICE.md) 和 [TRADEMARK.md](./TRADEMARK.md)。

## Stego 的不同之处

### 不只是轮换，而是会故障转移的多账户池

- **一键创建账户池。** 当设置界面发现同一提供商驱动下有两个或更多账户时，可以一键用这些账户创建池。一个池跨越同一驱动下的多个账户；支持的形态包括 Claude Code、Codex、通过 ACP 接入的 Gemini CLI，以及其他已配置的提供商实例。
- **粘性线程亲和。** 只要账户仍然可用，活动线程就保持在同一个账户上，而不是每条消息都重新轮换，从而保留提供商侧提示词缓存的局部性。
- **配额感知自动故障转移。** 用量窗口、配额冷却、速率限制冷却、错误退避和账户优先级，会进入确定性的选择策略（`leastUsed`、`earliestReset`、`roundRobin` 或 `priority`）。当活动账户触发配额上限时，池可以自动选择另一个成员。
- **移动后仍保留上下文。** 兼容的同驱动迁移可以重启并恢复；否则 Stego 会从可见线程历史创建完整上下文交接。跨提供商迁移总是使用这种交接形式，并且可能消耗 token。

### 跨提供商故障转移链

- 有序链可以连接账户池或具体的提供商账户，例如 **Claude 池 → Codex 池 → 支持 Gemini 的 ACP 账户**。
- 线程从第一个节点开始运行时即加入该链。只有当前路径耗尽后，才会尝试后续节点。
- 链游标只向前移动，重复目标和循环会被跳过。故障转移会明确显示在线程时间线中，而不是静默更换提供商。

### 有实测数字的 Rust 原生核心

`stego-poold` 是一个 Rust sidecar 守护进程，负责确定性的池选择、冷却与亲和状态，以及高性能转录扫描。Node 控制平面保存持久状态并恢复守护进程状态，Rust 则处理热路径。

在采用 M1 scan-cache 下推的使用量/转录扫描路径上进行端到端测量（符合提供商形态的合成语料各约 52 MiB，热身后三次计时取中位数，搭载 i7-13700 的 Windows 机器）：

- **Claude 使用量扫描：** TypeScript 基线 142.8 ms → scan-cache 路径 25.1 ms，端到端**快 5.68 倍**。
- **Codex 使用量扫描：** TypeScript 基线 182.0 ms → scan-cache 路径 31.3 ms，端到端**快 5.82 倍**。
- 采用紧凑 scan-cache 行后，**传输负载较此前的 full-object 守护进程响应减少 82–90%**，且结果与 TypeScript 结果逐字节一致。
- 扫描引擎单独运行的微基准仍显示，Claude 并行扫描最高 **11.31 倍**、Codex 为 **11.11 倍**；峰值 RSS 在 Claude 和 Codex 上分别低 **7.16 倍**和 **8.21 倍**。这些范围更窄的数字只是辅助信息，以上端到端测量为主。

这些数字是在一台机器上使用合成提供商语料测得的，不是跨平台保证。方法、原始数据和注意事项见 [crates/transcript-scan/RESULTS.md](./crates/transcript-scan/RESULTS.md)。

### 多端与远程就绪

- 本地优先的 WebSocket 控制平面，客户端共享类型安全契约
- Web 客户端、继承的 Electron 桌面兼容层，以及 React Native/Nitro 移动客户端
- 可从另一台设备控制工作站的远程就绪架构
- `apps/desktop-tauri` 中存在明确标注为进行中的轻量 Tauri v2 壳基础；生产化缺口也已如实记录

### 明确的边界

Stego 不会创建额外的提供商账户、绕过提供商配额规则，也不会隐藏账户选择。池成员资格是用户对有权使用的提供商实例所做的显式配置。

## 架构

```mermaid
flowchart LR
  Web["Web 客户端"] --> Server["Node 控制平面服务器"]
  Desktop["桌面壳<br/>当前 Electron · Tauri v2 开发中"] --> Server
  Mobile["移动客户端"] --> Server
  Server --> Orchestrator["事件溯源编排器"]
  Orchestrator --> Poold["stego-poold<br/>Rust sidecar"]
  Poold --> Selection["配额感知选择<br/>线程固定 + 冷却"]
  Poold --> Scanner["并行转录扫描器"]
  Orchestrator --> Chains["有序故障转移链<br/>完整上下文交接"]
  Orchestrator --> Claude["Claude Code 实例"]
  Orchestrator --> Codex["Codex 实例"]
  Orchestrator --> Acp["ACP 代理<br/>包括 Gemini CLI"]
```

TypeScript 服务器仍然是产品控制平面，负责提供商监督、持久化、认证、远程访问和客户端同步。Rust 只引入到所有权边界窄且可测量的位置。`packages/contracts` 继续作为通信契约边界，使 Web、桌面、移动端和未来的壳实现无需分叉协议即可演进。

当前架构边界和迁移计划见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

## 安装与下载

### 预构建下载

预构建下载请从 [GitHub Releases 页面](https://github.com/KimDaeHyun00/stego/releases) 获取。请勿相信重新打包的二进制文件。

### 从源码构建

前提条件：

- Git
- [Vite+](https://viteplus.dev/guide/)（`vp` 会安装并使用仓库固定的 Node 版本）
- Rust stable——池守护进程、转录扫描器和原生辅助组件需要

如需安装 Vite+：

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

克隆并运行开发构建：

```sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev
```

打开开发运行器输出的配对 URL。首次开发启动也会尝试构建 `stego-poold`；如需显式构建，请运行：

```sh
vp run build:pool-core
```

如果需要捆绑的本地服务器构建，而不是开发服务器：

```sh
vp run build:desktop
node apps/server/dist/bin.mjs
```

打包构建会把该入口暴露为 `stego` 命令；上面的直接 `node` 调用是源码树中的等效方式。内部 workspace 包使用 `@stego-dev/*` 作用域。

正常运行时状态位于 `~/.stego` 下，也可以使用 `STEGO_HOME` 显式隔离。实验时请使用独立目录，永远不要让开发服务器指向正在使用的生产状态目录。

## 文档

- [架构](./docs/ARCHITECTURE.md) — 当前控制平面、池守护进程、故障转移和桌面边界
- [开发运行手册](./docs/operations/00_development.md) — 设置、端口、检查、开发服务器和本地产物构建
- [转录扫描结果](./crates/transcript-scan/RESULTS.md) — 一致性测试语料、基准方法、测量值和注意事项
- [Tauri 桌面壳](./apps/desktop-tauri/README.md) — 开发基础的真实状态和生产替代标准
- [用户指南索引](./docs/user/README.md) — 线程、提供商、远程访问、设置和工作流指南
- [品牌套件](./docs/BRAND.md) — Stego 标志、颜色和使用规则

## 社区与贡献

- **错误报告：** 使用[错误报告表单](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml)，附上最小复现和已脱敏日志。
- **功能想法：** 在打开大型 PR 之前，先提交[功能请求](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml)。
- **安全问题：** 遵循[安全政策](./.github/SECURITY.md)；在维护者有合理机会响应之前，不要公开披露漏洞。
- **Pull request：** 一个 PR 只解决一个问题，附上验证结果，并在提交前运行 `vp run check:changed`。请先阅读[开发运行手册](./docs/operations/00_development.md)。

当前最有价值的贡献是可复现的错误报告、实测性能数据、文档修正，以及尊重架构边界的范围明确的修复。

## 许可证与归属

Stego 的源代码以 [MIT License](./LICENSE) 提供。原 T3 Code 的版权和许可声明保留在 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md) 中。Stego 是非官方项目，使用自己的名称和像素艺术品牌；上游商标边界请参阅 [TRADEMARK.md](./TRADEMARK.md)。
