<p align="center">
  <img src="./assets/brand/bots-banner.webp" alt="星空の下のStegoと6体のフェルトボット" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | <a href="./README.ko.md">한국어</a> | 日本語 | <a href="./README.zh.md">中文</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="ライセンス: MIT" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <a href="https://github.com/KimDaeHyun00/stego/releases"><img alt="最新リリース" src="https://img.shields.io/github/v/release/KimDaeHyun00/stego?color=346bf1" /></a>
  <img alt="コア: Rust + TypeScript" src="https://img.shields.io/badge/core-Rust%20%2B%20TypeScript-4f7cff.svg" />
</p>

# Stego

**Stegoは、Claude Code、Codex、Antigravity、Grok Build、OpenCodeなどのコーディングエージェントを、自分のパソコンの一か所にまとめて使うワークスペースです。** エージェントと直接コーディングすることも、ボットのチームに仕事を任せることもできます。1つのアカウントの使用量が上限に達すると、別のアカウントが作業を引き継ぎます。

[ホームページ](https://kimdaehyun00.github.io/stego/ja/) · [ダウンロード](https://github.com/KimDaeHyun00/stego/releases/latest) · [ユーザーガイド(英語)](./docs/user/README.md) · [v0.3からの変更点](#v03からの変更点)

![マスター1体、キャプテン3体とその下のボットが、それぞれ別のAIで働く組織図](./apps/marketing/public/bots/ja/chart.webp)

_Stego v0.19.0の実際の画面です。プロジェクト、会話、テスト結果は例です。_

> Stegoは、MITライセンスで公開されているT3 Codeから分かれた、コミュニティが保守する独立プロジェクトです。T3 Tools, Inc.と提携しておらず、承認も受けていません。[NOTICE.md](./NOTICE.md)と[TRADEMARK.md](./TRADEMARK.md)をご覧ください。

## できること

### 使用量の上限に達しても止まりません

スレッドやボットの作業が使用量の上限に達しても、何も設定せずにそのまま続きます。まず同じモデルを使える別のアカウントを探し、なければ決めておいたフォールバックモデル、その次に別のモデルや別のAIを探します。

- 別のAIに移ると、そのAIがこれまでの会話を文章として読みます。どこからどこへ、なぜ移ったのかがスレッドに1行で残ります。
- すべてのアカウントが上限に達しているときは、スレッドは最初に上限が解除された時点で続きます。ボットの作業はそこで終わり、いつ解除されるかを知らせます。
- 使った分だけ料金がかかるアカウントを、Stegoが勝手に選ぶことはありません。
- オフにするには **設定 → スレッド → 使用量の上限** を開きます。順番を自分で決めたいときは[アカウントプールとフォールバックチェーン](#アカウントプールとフォールバックチェーン)を作ってください。

### 1つのチャットでチーム全体を動かします

- **マスターは1体、プロジェクトごとにキャプテンが1体。** マスターにしてほしいことを伝えると、そのプロジェクトのキャプテンが受け取り、下のボットに分けて渡します。ボットごとに別のAIを使え、組織図でカードをドラッグして配置を変えられます。
- **ライブスウォーム。** キャプテンのチャットに`/stgswarm`と目標を書くと、チームが同じフォルダで一緒に働きます。同時に働けるのは最大16体で、1つの掲示板で互いに質問し、答えます。誰が誰と話しているかを見たり、好きなメンバーに話しかけたり、一時停止したりできます。
- **覚えて、自分の口調で話すボット。** ボットが覚えたいことや学びたいことは、承認してはじめて保存され、あとから取り消せます。知らせは自分の口調で届けてくれます。フェルトのキャラクターは21種類です。

<a href="./apps/marketing/public/bots/ja/chat.webp"><img src="./apps/marketing/public/bots/ja/chat.webp" width="49%" alt="クーポンのバグが直ったと知らせるマスターと、承認待ちの計画、作業中のスウォーム" /></a> <a href="./apps/marketing/public/bots/ja/swarm.webp"><img src="./apps/marketing/public/bots/ja/swarm.webp" width="49%" alt="誰が働き、誰が待ち、誰と話しているかを示すスウォームのグラフ" /></a>

### 何をしたか、確かめたかがわかります

- **作業手順。** どのAIでも同じ順番で働きます。小さな仕事はすぐに済ませ、普通の仕事は目標とタスクを決めてから進めて確かめ、大きな仕事は、つないである別のAIがあればもう一度見直します。コードを直したあと何も実行せずに終えると、Stegoが一度だけ差し戻します。最初からオンで、**設定 → 試験的機能** でオフにできます。今わかっているのは次のことです。練習用プロジェクトで170回比べたところ、小さな仕事が目立って遅くなることはありませんでした。結果が良くなるという証拠はまだありません。
- **作業記録。** 頼んだこと、進み具合、結果が1つのチェックリストにまとまります。送ったリンクも、なぜ送ったかと一緒に残ります。
- **作業ルール。** 「これからは必ずテストから書いて」と言うと、これからもそうするかをカードがたずねます。作業の前にどのくらい質問するかも選べます。

<a href="./apps/marketing/public/bots/ja/code.webp"><img src="./apps/marketing/public/bots/ja/code.webp" width="49%" alt="5段階のうち3つが終わったタスクリストが横に見えるコーディングの会話" /></a> <a href="./apps/marketing/public/bots/ja/record.webp"><img src="./apps/marketing/public/bots/ja/record.webp" width="49%" alt="進行中の作業と終わった作業、くわしく開いた1件が見える作業記録" /></a>

### 1つのメッセージで、もっと多くのことを

- **複数のAIに同時に頼む。** 「AntigravityはREADMEの誤字を探して。ClaudeはOpusでテストの一覧を整理して。」それぞれの仕事は指定したAIが行い、答えは1つにまとまります。
- **画像と動画。** ページに必要な画像は、Codexで使っているChatGPTアカウントが描きます。そのプランの使用量を使い、追加の料金はかかりません。音のない短い動画は、自分のパソコンで作ります。
- **Stegoのコマンド。** `/stgswarm`、`/stgplan`、`/stgreview`、`/stggrill-me`を、各AIのもとのコマンドと並べて使えます。
- **会話の横で開くファイルとリンク。** 画像、PDF、ウェブページが会話の横のパネルで開きます。

くわしくは[ユーザーガイド(英語)](./docs/user/README.md)をご覧ください: [ボット](./docs/user/bots.md)、[ライブスウォーム](./docs/user/live-swarms.md)、[使用量の上限](./docs/user/usage.md#when-an-account-is-used-up)、[作業記録](./docs/user/work-record.md)、[作業ルール](./docs/user/work-rules.md)。

## どのくらい速いか

Windows 11のパソコン1台(Intel i7-13700)で、変更の前と後に測った中央値です。作成した会話とリポジトリのコピーを使いました。リンク先に、測り方、速くならなかった場合、限界が書いてあります。別のパソコンでは値が変わります。

| 時間がかかること                                                        |     前 |         後 | バージョン                                                |
| ----------------------------------------------------------------------- | -----: | ---------: | --------------------------------------------------------- |
| ファイルリンクの多い100 KBの回答が伸びるとき、1回の更新ごと             | 121 ms | **5.4 ms** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/67)  |
| 長い会話を開いて読めるようになるまで                                    | 209 ms | **147 ms** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/72)  |
| 起動の遅いローカルツールサーバーを8つ使うClaudeの会話を再開するとき     |  6.6秒 |  **2.5秒** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/65)  |
| 40 ms離れた別の端末のブラウザーで初めて開くとき                         |  1.5秒 |  **0.6秒** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/85)  |
| 3,000回やり取りした会話で、回答が終わるたびに行う読み込み               | 276 ms |  **13 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/112) |
| エージェントが3,000回やり取りした会話に書き込む前の確認                 | 524 ms | **7.3 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/113) |
| 1,000回やり取りした会話を別のアカウントへ渡すための読み込み             |  1.1秒 |  **0.6秒** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/118) |
| 回答のあとに残す保存ポイント。変更のないリポジトリが3つあるプロジェクト |  1.6秒 |  **0.7秒** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/90)  |
| 同じ処理。Gitのパックファイルが625個たまったリポジトリ                  |  4.5秒 |  **2.6秒** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/89)  |
| ファイルが35,816個あるリポジトリで、変更したファイルと行数を読む        |  1.3秒 |  **0.7秒** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/92)  |
| すでに知っているリポジトリ8つの再確認(Gitプログラム24個 → 0個)          | 607 ms | **2.8 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/107) |
| Rust: 使用量の画面のためにClaudeの記録52 MiBを読む                      | 143 ms |  **25 ms** | [測定結果](./crates/transcript-scan/RESULTS.md)           |
| Rust: 同じ処理、Codexの記録                                             | 182 ms |  **31 ms** | [測定結果](./crates/transcript-scan/RESULTS.md)           |
| Rust: ターミナルの出力が見えるまで                                      | 399 ms |  **91 ms** | [測定結果](./crates/provcore/RESULTS.md)                  |

Rustに移した部分は、重い回答を処理するときのメインスレッドのCPU使用も64〜79%減らしました。

## v0.3からの変更点

| バージョン                                                                                                                               | 日付           | 新しくなったこと                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [v0.20.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.20.0)                                                                    | 2027-01-02     | 上限や失敗を自分で乗り越え、止めればいつでも止まるボット。入力欄の返信の提案、画面とひと続きの右パネル。                                                  |
| [v0.19.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.19.0)                                                                    | 2027-01-01     | 作業手順。どのAIも同じ順番で働き、確認せずに終えると一度だけ差し戻されます。長い会話とGitが速くなりました。                                               |
| [v0.18.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.18.0)                                                                    | 2026-12-30     | ひと続きになったサイドバーと本文、折りたためる詳細カード、自分の口調で報告するボット、これまでで最大の高速化。                                            |
| [v0.17.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.17.0)                                                                    | 2026-12-29     | 結果まで見えるチェックリストになった作業記録、会話の横のタスクリスト、リンクごとの送った理由。                                                            |
| [v0.16.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.16.0)                                                                    | 2026-12-29     | 作業記録、作業ルール、作業前の質問、短い動画、むだなコードを減らす[Ponytail](https://github.com/DietrichGebert/ponytail)ルール。                          |
| [v0.15.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.15.0)                                                                    | 2026-12-27     | AIとボットが必要な画像を自分で描きます。                                                                                                                  |
| [v0.14.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.14.0)                                                                    | 2026-12-27     | プールがなくても、使用量の上限で別のアカウントが引き継ぎます。すりガラスのようなサイドバー、パソコンの忙しさがわかる1行。                                 |
| [v0.13.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.13.0)                                                                    | 2026-12-26     | プロジェクトの記憶。以前の決定や失敗が新しい会話に引き継がれます。長い会話のメモリ使用が減りました。                                                      |
| [v0.12.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.12.0)                                                                    | 2026-12-26     | マスターがチーム全体を1枚のカードで提案し、ボットは`SOUL.md`で専門家になります。1つのメッセージを複数のAIに分けて頼めます。コマンドは`/stg`で始まります。 |
| [v0.11.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.11.0)                                                                    | 2026-12-24     | すべてのプロジェクトを率いるマスターと、プロジェクトごとのキャプテン。プロジェクト別のサイドバー、右クリックメニュー、新しいアプリアイコン。              |
| [v0.10.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.10.0)                                                                    | 2026-12-24     | 掲示板とグラフのあるライブスウォーム。入力欄の **+** メニュー。                                                                                           |
| [v0.7.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.7.0)〜[v0.8.1](https://github.com/KimDaeHyun00/stego/releases/tag/v0.8.1) | 2026-12-23〜24 | 作り直したボットの画面、動く状態表示、地平線の背景、新しい読み込み画面。                                                                                  |
| [v0.4.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.4.0)〜[v0.6.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.6.0) | 2026-12-20〜22 | 互いに仕事を任せるボット、ルーチン、すべてのAIアカウントをまとめた画面、プロバイダー別のモデル選択。                                                      |

すべてのバージョンは[リリース一覧](https://github.com/KimDaeHyun00/stego/releases)にあります。

## アカウントプールとフォールバックチェーン

これらがなくても、使用量の上限で別のアカウントが引き継ぎます。順番を自分で決めたいときに作ってください。

- **アカウントプール。** 1つのプロバイダーの複数のアカウントを、設定でワンクリックでまとめます。スレッドは使っているアカウントにとどまってプロバイダーのプロンプトキャッシュを使い続け、そのアカウントが上限に達したときだけ移ります。次のアカウントの選び方は`leastUsed`、`earliestReset`、`roundRobin`、`priority`から決めます。
- **フォールバックチェーン。** プールとアカウントをつなぐ順番です。たとえば **Claudeプール → Codexプール → Antigravity** です。前のものが上限に達したときだけ次へ進み、くり返しは飛ばされ、切り替わるたびにスレッドに表示されます。
- **一緒に移るもの。** 同じプロバイダーのアカウントどうしなら、セッションをそのまま再開できることが多くあります。そうでないときは、次のエージェントがこれまでの会話を読み、その分のトークンを使います。

Stegoは、アカウントを代わりに作ったり、プロバイダーの使用量ルールを回避したり、どのアカウントを使っているかを隠したりしません。

## 構成

```mermaid
flowchart LR
  Web["ウェブクライアント"] --> Server["Nodeコントロールプレーンサーバー"]
  Desktop["デスクトップシェル<br/>現在はElectron · Tauri v2は開発中"] --> Server
  Mobile["モバイルクライアント"] --> Server
  Server --> Orchestrator["イベントソーシングのオーケストレーター"]
  Server --> Bots["マスター、キャプテン、ボット<br/>ライブスウォーム"]
  Bots --> Orchestrator
  Orchestrator --> Poold["stego-poold<br/>Rustサイドカー"]
  Poold --> Selection["使用量を見てアカウントを選択<br/>スレッド固定 + クールダウン"]
  Poold --> Scanner["並列の会話記録スキャナー"]
  Orchestrator --> Chains["使用量の上限での引き継ぎ<br/>プールとフォールバックチェーン"]
  Orchestrator --> Claude["Claude Code"]
  Orchestrator --> Codex["Codex"]
  Orchestrator --> Others["Antigravity · Grok Build · OpenCode<br/>Kiro · Pi · Muse Code · fx · ACPエージェント"]
```

製品の中心はTypeScriptのサーバーです。プロバイダーの管理、保存、認証、リモート接続、クライアントの同期を担当します。Rustは、役割がはっきりしていて効果を測れるところにだけ使います。`stego-poold`がアカウントを選び、使用履歴を読みます。`packages/contracts`が通信の取り決めを定めているので、ウェブ、デスクトップ、モバイルがプロトコルを分けずに発展できます。

現在の境界と移行計画は[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)をご覧ください。

## インストール

### ダウンロード

| システム                 | [最新リリース](https://github.com/KimDaeHyun00/stego/releases/latest)のファイル       |
| ------------------------ | ------------------------------------------------------------------------------------- |
| Windows x64              | `Stego-<バージョン>-x64.exe`                                                          |
| Linux x64                | `Stego-x86_64.AppImage`。DebianとUbuntuでは`Stego-<バージョン>-amd64.deb`も使えます。 |
| サーバーとコマンドライン | `stego-<バージョン>-win32-x64.zip`、`stego-<バージョン>-linux-x64.tar.gz`             |

デスクトップアプリは新しいバージョンを自分で見つけます。エージェントが1つ以上必要ですが、ようこそページがClaude Code、Codex、Antigravityをインストールし、サインインまで案内します。

サーバーで使う場合や、デスクトップアプリなしでブラウザーから使う場合は、`stego`コマンドを1行でインストールできます。Nodeもコンパイラも不要で、新しいバージョンは`stego update`で入ります。

```sh
curl -fsSL https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts/install.sh | sh
# Windows PowerShell: irm https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts/install.ps1 | iex
```

Windowsのインストーラーにはまだ署名がないため、開くときにWindowsが警告することがあります。リリースにある`SHA256SUMS`でファイルを確かめられます。macOS、ARM、スマートフォン向けのファイルはまだありません。これらではソースからビルドしてください。

### ソースからビルド

Git、[Vite+](https://viteplus.dev/guide/)(`vp`が正しいバージョンのNodeを用意します)、Rust stableが必要です。Rustはプールデーモン、会話記録スキャナー、ネイティブヘルパーに使います。

必要ならVite+をインストールします:

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

リポジトリを取得して開発ビルドを実行します:

```sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev
```

開発サーバーが表示するペアリングURLを開いてください。初回の起動では`stego-poold`も一緒にビルドします。個別にビルドするには次を実行します:

```sh
vp run build:pool-core
```

開発サーバーではなく、まとめてビルドしたローカルサーバーを使う場合:

```sh
vp run build:desktop
node apps/server/dist/bin.mjs
```

配布版では、この実行ファイルを`stego`コマンドとして使います。内部パッケージの名前は`@stego-dev/*`です。

データは通常`~/.stego`に置かれます。分けて使うには`STEGO_HOME`を指定してください。実験には別のフォルダを使い、開発サーバーを実際に使っているデータフォルダにつながないでください。

## ドキュメント

- [ユーザーガイド](./docs/user/README.md): スレッド、ボット、プロバイダー、リモート接続、設定
- [構成](./docs/ARCHITECTURE.md): コントロールプレーン、プールデーモン、自動切り替え、デスクトップの境界
- [開発ガイド](./docs/operations/00_development.md): セットアップ、ポート、チェック、開発サーバー、ローカルビルド
- [会話記録スキャナーの測定結果](./crates/transcript-scan/RESULTS.md): 検証データ、測り方、値、限界
- [Tauriデスクトップシェル](./apps/desktop-tauri/README.md): 開発中のシェルで今できることとできないこと
- [ブランドガイド](./docs/BRAND.md): Stegoのロゴ、色、使い方

## コミュニティと貢献

- **バグ報告:** [バグ報告フォーム](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml)に、最小限の再現手順と個人情報を消したログを書いてください。
- **機能の提案:** 大きなPRを開く前に[機能の提案](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml)を出してください。
- **セキュリティ:** [セキュリティポリシー](./.github/SECURITY.md)に従い、保守担当者が対応する時間を持つ前に脆弱性を公開しないでください。
- **プルリクエスト:** 1つのPRで扱う問題は1つにし、確認した結果を書き、出す前に`vp run check:changed`を実行してください。まず[開発ガイド](./docs/operations/00_development.md)をお読みください。

今いちばん役に立つのは、再現できるバグ報告、実際に測った性能データ、ドキュメントの修正、範囲のはっきりした修正です。

## ライセンスと出典

Stegoのソースコードは[MIT License](./LICENSE)で提供されます。元のT3 Codeの著作権とライセンス表記は[LICENSE](./LICENSE)と[NOTICE.md](./NOTICE.md)にそのまま残しています。Stegoは非公式のプロジェクトで、独自の名前とピクセルアートのブランドを使っています。元の商標との境界は[TRADEMARK.md](./TRADEMARK.md)をご覧ください。
