<p align="center">
  <img src="./assets/brand/banner-github.svg" alt="Stego" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.ko.md">한국어</a> | <a href="./README.ja.md">日本語</a> | 中文
</p>

# Stego

Stego 是一个开源、由 Rust 加速的编码代理多账户控制平面，面向同时使用 Claude Code、Codex、Gemini 等终端原生代理的开发者。它希望把速率限制、上下文切换成本和分散的工作站状态收拢到一个快速的本地界面中。

Stego 以 MIT 许可的 T3 Code 代码库为起点，但作为独立社区分叉，专注于配额感知的多账户池和像素抖动的黑曜石界面。

> Stego 是非官方分叉，不隶属于 T3 Tools, Inc.，也未获得其认可。请参阅 [NOTICE.md](./NOTICE.md) 与 [TRADEMARK.md](./TRADEMARK.md)。

## 为什么是 Stego？

- **多个账户，一个驾驶舱。** 在隔离的官方 CLI 配置之间轮换 Claude Code、Codex 和 Gemini 工作，同时保留可审计线程。
- **配额感知设计。** 账户池围绕用量窗口、冷却时间、健康状态和提供商约束设计，而不是简单轮询。
- **本地优先，支持远程。** 控制平面运行在工作站上，其他设备可以连接；凭据继续保存在官方 CLI 的位置。
- **Rust 高速路径。** 第二阶段将把池选择、进程监督和热点状态移入 Cargo workspace，并规划 Tauri v2 桌面壳。
- **有意识的界面。** 黑曜石深色表面、钴蓝强调色、像素艺术，以及英语、韩语、日语、中文本地化。

## 功能概览

- 继承 T3 Code 生产级 WebSocket 架构的多线程代理控制
- 当前以 Web 客户端为中心，分叉重构期间保留桌面和移动兼容性
- Claude Code、Codex、Gemini 账户池模型（第二阶段）
- 隔离官方 CLI 配置，而不是提取或收集凭据
- 像素抖动 Stego 品牌系统和新的空状态艺术作品
- MIT 开源许可与透明的分叉归属说明

## 架构

```mermaid
flowchart LR
  Web[Web 客户端] --> Server[Node 控制平面服务器]
  Desktop[Tauri v2 桌面壳<br/>第二阶段] --> Server
  Server --> Rust[Rust crates<br/>第二阶段]
  Rust --> Pool[pool-core<br/>配额 + 账户选择]
  Server --> Claude[Claude Code CLI 配置]
  Server --> Codex[Codex CLI 配置]
  Server --> Gemini[Gemini CLI 配置]
```

## 仓库结构

```text
apps/
  web/          React 控制平面 UI
  server/       WebSocket 服务器和提供商编排
  desktop/      当前 Electron 壳（兼容性保留）
  mobile/       React Native 客户端（兼容性保留）
crates/         计划的 Rust Cargo workspace（第二阶段）
packages/       共享契约、运行时、提供商和集成
assets/brand/   Stego SVG 品牌资产
docs/           架构、品牌、运维和内部文档
```

## 开发快速开始

```powershell
git clone -c core.longpaths=true <your-stego-remote> stego
cd stego
vp i
vp run dev --home-dir "C:/path/to/.stego-dev-home"
```

常用检查：

```powershell
vp run i18n:check
vp run check:changed
vp run typecheck
```

## 路线图

### 第一阶段 — 独立基础

- Stego 品牌系统、多语言 README、声明和仓库文档
- 首页与新线程 hero 的黑曜石/钴蓝界面
- 保留 MIT 归属，同时与 T3 Code 商标清晰分离

### 第二阶段 — Rust 账户池

- 用 `crates/pool-core` 处理账户健康、配额窗口、冷却时间和选择策略
- 隔离 Claude Code、Codex、Gemini 官方 CLI 配置
- `apps/desktop-tauri` 初始 Tauri v2 壳

### 第三阶段 — 产品深度

- 编排器和 UI 中的账户池感知路由
- 完整界面本地化
- 迁移工具、发布打包和兼容性测试

## 许可证与归属

Stego 使用 MIT 许可证。原 T3 Code 的版权和许可声明保留在 [LICENSE](./LICENSE) 与 [NOTICE.md](./NOTICE.md) 中。T3 Code 商标、标志和品牌不会作为 Stego 品牌使用。
