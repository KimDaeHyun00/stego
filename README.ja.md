<p align="center">
  <img src="./assets/brand/banner-github.svg" alt="Stego" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.ko.md">한국어</a> | 日本語 | <a href="./README.zh.md">中文</a>
</p>

# Stego

Stegoは、Claude Code、Codex、Geminiなどのコーディングエージェントを複数アカウントで運用するための、オープンソースのRustアクセラレーテッド・コントロールプレーンです。レートリミット、コンテキスト切り替え、分散したワークステーション状態を、高速なローカルインターフェースに集約することを目指しています。

StegoはMITライセンスのT3 Codeコードベースを起点としながら、クォータを意識したマルチアカウントプールとピクセルディザリングのオブシディアンUIに集中する独立したコミュニティフォークです。

> Stegoは非公式フォークであり、T3 Tools, Inc.と提携しているわけでも、承認されているわけでもありません。[NOTICE.md](./NOTICE.md)と[TRADEMARK.md](./TRADEMARK.md)を参照してください。

## なぜStegoか

- **複数アカウントを一つのコックピットに。** 公式CLIプロファイルを分離したまま、Claude Code、Codex、Geminiの作業をローテーションできます。
- **クォータ認識設計。** 単純なラウンドロビンではなく、使用ウィンドウ、クールダウン、アカウント状態、プロバイダー固有の制約を中心に設計します。
- **ローカルファーストでリモート対応。** ワークステーションでコントロールプレーンを動かし、別デバイスから接続できます。資格情報は公式CLIの管理領域に残します。
- **Rustによる高速経路。** Phase 2でプール選択、プロセス監督、ホットパス状態をCargoワークスペースへ移し、Tauri v2デスクトップシェルを計画します。
- **明快なインターフェース。** オブシディアンの暗色面、コバルトアクセント、ピクセルアート、英語・韓国語・日本語・中国語のローカライズを重視します。

## 機能概要

- T3 Codeの実運用向けWebSocketアーキテクチャを継承したマルチスレッド制御
- 現在はWebクライアント中心。フォーク再構成中もデスクトップ・モバイル互換性を維持
- Claude Code、Codex、Gemini向けアカウントプールモデル（Phase 2）
- 資格情報の抽出ではなく公式CLIプロファイルの分離
- ピクセルディザリングのStegoブランドとホーム/新規スレッドのアートワーク
- MITライセンスと透明なフォーク帰属表示

## アーキテクチャ

```mermaid
flowchart LR
  Web[Webクライアント] --> Server[Nodeコントロールプレーンサーバー]
  Desktop[Tauri v2デスクトップシェル<br/>Phase 2] --> Server
  Server --> Rust[Rust crates<br/>Phase 2]
  Rust --> Pool[pool-core<br/>クォータ + アカウント選択]
  Server --> Claude[Claude Code CLIプロファイル]
  Server --> Codex[Codex CLIプロファイル]
  Server --> Gemini[Gemini CLIプロファイル]
```

## リポジトリ構造

```text
apps/
  web/          ReactコントロールプレーンUI
  server/       WebSocketサーバーとプロバイダーオーケストレーション
  desktop/      現在のElectronシェル（互換性維持）
  mobile/       React Nativeクライアント（互換性維持）
crates/         Rust Cargoワークスペース計画（Phase 2）
packages/       共有コントラクト、ランタイム、プロバイダー、統合
assets/brand/   Stego SVGブランドキット
docs/           アーキテクチャ、ブランド、運用、内部ドキュメント
```

## 開発クイックスタート

```powershell
git clone -c core.longpaths=true <your-stego-remote> stego
cd stego
vp i
vp run dev --home-dir "C:/path/to/.stego-dev-home"
```

確認コマンド:

```powershell
vp run i18n:check
vp run check:changed
vp run typecheck
```

## ロードマップ

### Phase 1 — 独立基盤

- Stegoブランド、翻訳README、通知文書、リポジトリ文書
- ホームと新規スレッドヒーローのオブシディアン/コバルトUI
- MIT帰属を保ちながらT3 Code商標から分離

### Phase 2 — Rustアカウントプール

- アカウント状態、クォータウィンドウ、クールダウン、選択ポリシーの`crates/pool-core`
- Claude Code、Codex、Gemini公式CLIプロファイルの分離
- `apps/desktop-tauri`の初期Tauri v2シェル

### Phase 3 — 製品の深化

- オーケストレーターとUIのプール認識ルーティング
- インターフェース全体のローカライズ
- 移行ツール、リリースパッケージ、互換性テスト

## ライセンスと帰属

StegoはMITライセンスです。T3 Code原本の著作権とライセンス表示は[LICENSE](./LICENSE)および[NOTICE.md](./NOTICE.md)に保持されています。T3 Codeの商標、ロゴ、ブランディングはStegoのブランディングとして使用しません。
