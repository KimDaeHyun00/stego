<p align="center">
  <img src="./assets/brand/bots-banner.webp" alt="星空の下のStegoと6体のフェルトボット" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.ko.md">한국어</a> | 日本語 | <a href="./README.zh.md">中文</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <a href="https://github.com/KimDaeHyun00/stego/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/KimDaeHyun00/stego?color=346bf1" /></a>
  <img alt="Core: Rust + TypeScript" src="https://img.shields.io/badge/core-Rust%20%2B%20TypeScript-4f7cff.svg" />
</p>

# Stego

**Stegoは、Claude Code、Codex、Gemini CLIをひとつの場所で使えるローカルワークスペースです。** Codeで直接コーディングするか、ボットにタスクを任せられます。アカウントプールを設定すれば、上限に達しても利用可能な別のアカウントでスレッドを続けられます。

## ボットワークスペース

「フィルターを閉じると検索欄からフォーカスが外れるのはなぜ?」とボットに尋ね、その質問をタスクに変えます。実行前に計画を編集し、確認している間にモバイル表示のチェックをキューに入れられます。

_Stegoの実際の画面です。会話とテスト結果は例示です。[Stego v0.3.0 リリースノート](https://github.com/KimDaeHyun00/stego/releases/tag/v0.3.0)_

![検索フォーカスを復元する3段階の計画の承認を待つStego](./apps/marketing/public/bots/ja/plan.webp)

**21種類のフェルトキャラクター**からボットの顔を選べます。ボットごとに会話とタスクキューがあります。完了したタスクを開くと、変更内容と検証結果を見直せます。

<a href="./apps/marketing/public/bots/ja/characters.webp"><img src="./apps/marketing/public/bots/ja/characters.webp" width="49%" alt="歩く恐竜と21種類から選べるキャラクターピッカー" /></a> <a href="./apps/marketing/public/bots/ja/results.webp"><img src="./apps/marketing/public/bots/ja/results.webp" width="49%" alt="キーボードとモバイルのテスト結果を見せるネモ" /></a>

[ボットを見る](https://kimdaehyun00.github.io/stego/ja/#bots) · [チャット](./apps/marketing/public/bots/ja/chat.webp) · [タスクキュー](./apps/marketing/public/bots/ja/queue.webp) · [履歴](./apps/marketing/public/bots/ja/history.webp)

StegoはMITライセンスのT3 Codeコードベースを起点とした、コミュニティによってメンテナンスされる独立フォークです。現在はクォータ認識オーケストレーション、Rustネイティブのホットパス、高速なマルチサーフェス・コントロールプレーンに注力しています。

> Stegoは非公式フォークであり、T3 Tools, Inc.と提携しているわけでも、承認されているわけでもありません。[NOTICE.md](./NOTICE.md)と[TRADEMARK.md](./TRADEMARK.md)を参照してください。

## Stegoの特徴

### 単純なローテーションではなくフェイルオーバーするマルチアカウントプール

- **ワンクリックのプール作成。** 設定画面で同じプロバイダードライバーのアカウントが2つ以上見つかると、それらのアカウントからワンクリックでプールを作成できます。プールは1つのドライバーに属する複数アカウントを対象とし、Claude Code、Codex、ACP経由のGemini CLI、その他の設定済みプロバイダーインスタンスをサポートします。
- **スレッド固定アフィニティ。** アカウントが利用可能な間、アクティブなスレッドは同じアカウントに固定されます。メッセージごとに無作為にローテーションするのではなく、プロバイダー側のプロンプトキャッシュの局所性を維持します。
- **クォータ認識の自動フェイルオーバー。** 使用状況ウィンドウ、クォータクールダウン、レートリミットクールダウン、エラーバックオフ、アカウント優先度が、決定論的な選択ポリシー(`leastUsed`、`earliestReset`、`roundRobin`、`priority`)に反映されます。アクティブなアカウントがクォータの壁に達すると、プールは別のメンバーを自動選択できます。
- **移動してもコンテキストを保持。** 互換性のある同一ドライバー間の移動では再起動して再開できます。それ以外では、Stegoが可視スレッド履歴からフルコンテキストハンドオフを作成します。プロバイダーをまたぐ移動では常にこのハンドオフ形式を使い、トークンを消費する場合があります。

### クロスプロバイダー・フェイルオーバーチェーン

- プールまたは個別のプロバイダーアカウントを順序付きで連結できます。例: **Claudeプール → Codexプール → Gemini対応ACPアカウント**。
- スレッドは最初のホップで開始するとチェインにオプトインします。後続のホップは、現在の経路が枯渇した後にだけ試行されます。
- チェインカーソルは前方向にのみ進み、重複するターゲットとループはスキップされます。フェイルオーバーは静かなプロバイダー切り替えではなく、スレッドのタイムラインに明示的に表示されます。

### 測定値を示すRustネイティブコア

`stego-poold`は、決定論的なプール選択、クールダウンとアフィニティの状態、高性能トランスクリプトスキャンを担当するRustサイドカーデーモンです。Nodeコントロールプレーンは永続状態を所有してデーモンの状態を復元し、Rustがホットパスを処理します。

M1 scan-cacheプッシュダウンを適用した使用量/トランスクリプトスキャンパスをエンドツーエンドで測定しました(プロバイダー形状の合成コーパス各約52 MiB、ウォームアップ後3回の計測の中央値、i7-13700搭載Windowsマシン):

- **Claude使用量スキャン:** TypeScriptベースライン 142.8 ms → scan-cacheパス 25.1 ms、エンドツーエンドで**5.68倍高速**。
- **Codex使用量スキャン:** TypeScriptベースライン 182.0 ms → scan-cacheパス 31.3 ms、エンドツーエンドで**5.82倍高速**。
- compact scan-cache rowにより、ワイヤーペイロードは以前のfull-objectデーモン応答と比べて**82–90%削減**され、結果はTypeScriptの結果とバイト単位で正確に一致します。
- スキャンエンジン単体のマイクロベンチマークでも、Claudeの並列スキャンは最大**11.31倍**、Codexでは**11.11倍**高速で、ピークRSSはClaudeで**7.16倍**、Codexで**8.21倍**低く測定されています。ただし、これらは上のエンドツーエンド測定より範囲の狭い副次的な数値です。

これらは1台のマシンで合成プロバイダーコーパスを使って測定した値であり、クロスプラットフォームの保証ではありません。方法論、生データ、注意点は[crates/transcript-scan/RESULTS.md](./crates/transcript-scan/RESULTS.md)にあります。

### マルチサーフェスとリモート対応

- クライアント間で共有される型付きコントラクトを持つ、ローカルファーストのWebSocketコントロールプレーン
- Webクライアント、継承されたElectronデスクトップ互換サーフェス、React Native/Nitroモバイルクライアント
- 別デバイスからワークステーションを操作できるリモート対応アーキテクチャ
- `apps/desktop-tauri`には進行中であることを明記した軽量Tauri v2シェルの基盤があり、プロダクション化に残る課題も曖昧にせず文書化されています

### 明確な境界

Stegoは予備のプロバイダーアカウントを作成したり、プロバイダーのクォータルールを回避したり、アカウント選択を隠したりしません。プールのメンバーシップは、ユーザーが利用権を持つプロバイダーインスタンスに対する明示的なユーザー設定です。

## アーキテクチャ

```mermaid
flowchart LR
  Web["Webクライアント"] --> Server["Nodeコントロールプレーンサーバー"]
  Desktop["デスクトップシェル<br/>現在はElectron · Tauri v2は開発中"] --> Server
  Mobile["モバイルクライアント"] --> Server
  Server --> Orchestrator["イベントソーシング・オーケストレーター"]
  Orchestrator --> Poold["stego-poold<br/>Rustサイドカー"]
  Poold --> Selection["クォータ認識選択<br/>スレッド固定 + クールダウン"]
  Poold --> Scanner["並列トランスクリプトスキャナー"]
  Orchestrator --> Chains["順序付きフェイルオーバーチェーン<br/>フルコンテキストハンドオフ"]
  Orchestrator --> Claude["Claude Codeインスタンス"]
  Orchestrator --> Codex["Codexインスタンス"]
  Orchestrator --> Acp["ACPエージェント<br/>Gemini CLIを含む"]
```

TypeScriptサーバーは、プロバイダー監督、永続化、認証、リモートアクセス、クライアント同期を担う製品コントロールプレーンであり続けます。Rustは所有権が狭く測定可能な場所に導入されています。`packages/contracts`はワイヤ境界として維持されるため、Web、デスクトップ、モバイル、将来のシェル実装はプロトコルをフォークせずに進化できます。

現在のアーキテクチャ境界と移行計画は[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)を参照してください。

## インストールとダウンロード

### プリビルド版ダウンロード

プリビルドのダウンロードは[GitHub Releasesページ](https://github.com/KimDaeHyun00/stego/releases)で公開されています。再パッケージされたバイナリは信用しないでください。

### ソースからビルド

前提条件:

- Git
- [Vite+](https://viteplus.dev/guide/)(`vp`がリポジトリで固定されたNodeバージョンをインストールして使用)
- Rust stable — プールデーモン、トランスクリプトスキャナー、ネイティブヘルパーに必要

必要に応じてVite+をインストールします:

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

クローンして開発ビルドを実行します:

```sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev
```

開発ランナーが出力するペアリングURLを開いてください。最初の開発起動でも`stego-poold`のビルドが試行されます。明示的にビルドする場合は次を実行します:

```sh
vp run build:pool-core
```

開発サーバーではなく、バンドル済みのローカルサーバービルドが必要な場合:

```sh
vp run build:desktop
node apps/server/dist/bin.mjs
```

パッケージ済みビルドではこのエントリーポイントが`stego`コマンドとして公開されます。上記の直接`node`呼び出しは、ソースツリーにおける同等の実行方法です。内部ワークスペースパッケージは`@stego-dev/*`スコープを使います。

ランタイム状態は通常`~/.stego`配下に置かれ、明示的な分離には`STEGO_HOME`を利用できます。実験には個別のホームを使い、開発サーバーを稼働中のプロダクション状態ディレクトリに向けないでください。

## ドキュメント

- [アーキテクチャ](./docs/ARCHITECTURE.md) — 現在のコントロールプレーン、プールデーモン、フェイルオーバー、デスクトップ境界
- [開発ランブック](./docs/operations/00_development.md) — セットアップ、ポート、チェック、開発サーバー、ローカル成果物ビルド
- [トランスクリプトスキャナー結果](./crates/transcript-scan/RESULTS.md) — 適合性確認コーパス、ベンチマーク方法、測定値、注意点
- [Tauriデスクトップシェル](./apps/desktop-tauri/README.md) — 開発基盤の現状とプロダクション置換基準
- [ユーザーガイド索引](./docs/user/README.md) — スレッド、プロバイダー、リモートアクセス、設定、ワークフローのガイド
- [ブランドキット](./docs/BRAND.md) — Stegoのマーク、色、使用ルール

## コミュニティとコントリビューション

- **バグ報告:** 最小限の再現手順と秘匿情報を除いたログを添えて、[バグ報告フォーム](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml)を使ってください。
- **機能提案:** 大きなPRを開く前に、まず[機能リクエスト](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml)を提出してください。
- **セキュリティ:** [セキュリティポリシー](./.github/SECURITY.md)に従い、メンテナーが対応する合理的な機会を得るまで脆弱性を公開しないでください。
- **プルリクエスト:** 1つのPRで1つの問題だけを扱い、検証結果を含め、提出前に`vp run check:changed`を実行してください。先に[開発ランブック](./docs/operations/00_development.md)を読んでください。

現在最も価値のある貢献は、再現可能なバグ報告、測定済みの性能データ、ドキュメント修正、アーキテクチャ境界を尊重するスコープを絞った修正です。

## ライセンスと帰属

Stegoのソースコードは[MIT License](./LICENSE)で提供されています。T3 Code原本の著作権およびライセンス表示は[LICENSE](./LICENSE)と[NOTICE.md](./NOTICE.md)に保持されています。Stegoは非公式プロジェクトであり、独自の名前とピクセルアートブランドを使用します。アップストリームの商標境界については[TRADEMARK.md](./TRADEMARK.md)を参照してください。
