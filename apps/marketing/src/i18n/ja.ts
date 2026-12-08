import type { Messages } from "./en";

export const ja: Messages = {
  layout: {
    defaultTitle: "Stego",
    defaultDescription:
      "Stego は、複数アカウントにまたがるコーディングエージェントのための、オープンソースで Rust 加速のコントロールプレーンです。",
    socialImageAlt:
      "Stego：コーディングエージェント向けマルチアカウントコントロールプレーンのピクセル・ステゴサウルスブランド。",
    homeLabel: "Stego ホーム",
    language: "言語",
    mitLicensed: "MIT ライセンス",
    unofficialFork: "T3 Code の独立フォーク",
    navFeatures: "機能",
    navPerformance: "パフォーマンス",
    navInstall: "インストール",
    navLicense: "ライセンス",
    github: "GitHub",
    footerTagline: "独立し、コミュニティが保守し、核心は常にオープン。",
  },
  home: {
    title: "Stego | コーディングエージェントのためのマルチアカウントコントロールプレーン",
    description:
      "Claude Code、Codex、Gemini、ターミナルネイティブなエージェントを、ひとつの高速 GUI から実行。クォータを意識したアカウントプール、プロバイダ横断フェイルオーバーチェイン、Rust によるローカル性能を備えています。",
    heroEyebrow: "T3 Code から派生した独立 MIT フォーク",
    heroTitle: ["すべてのエージェントアカウントを。", "ひとつの高速コックピットに。"],
    heroSub:
      "Stego は Claude Code、Codex、Gemini、ターミナルネイティブなエージェントを、クォータを意識するアカウントプール上でオーケストレーション。プロバイダ横断フェイルオーバーチェインと Rust 加速のローカルコアで、作業を止めません。",
    heroProof: [
      "クォータを意識するマルチアカウントプール",
      "Claude → Codex → Gemini フェイルオーバー",
      "MIT オープンソース",
    ],
    download: {
      generic: "Stego をダウンロード",
      windows: "Windows 版をダウンロード",
      windowsArch: "Windows 版をダウンロード（{arch}）",
      macos: "macOS 版をダウンロード",
      macosArch: "macOS 版をダウンロード（{arch}）",
      linux: "Linux 版をダウンロード",
      linuxArch: "Linux 版をダウンロード（{arch}）",
      viewReleases: "リリースを見る",
      github: "GitHub でスター",
      notePending:
        "デスクトップパッケージは準備中です。最初のアセットが公開されるまでは、正直に GitHub リリースページを開きます。",
      noteDirect: "{version} · 直接ダウンロード",
      noteFallback: "最新リリースに一致するアセットがまだないため、リリースページを開きます。",
      noteError: "最新リリースを確認できなかったため、リリースページを開きます。",
      allPlatforms: "すべてのプラットフォーム",
      directDownload: "直接アセット",
      releasesPage: "リリースページ",
      unavailable: "最新リリースに未収録",
    },
    visual: {
      poolTitle: "Claude プール",
      poolCaption: "分離された公式 CLI プロファイル 3 件",
      accountOne: "仕事用 · 42% 使用",
      accountTwo: "個人用 · クールダウンは 14:00 終了",
      accountThree: "バックアップ · 利用可能",
      chainTitle: "フェイルオーバーチェイン",
      chainStepOne: "Claude プールが枯渇",
      chainStepTwo: "Codex がコンテキストを引き継ぐ",
      chainStepThree: "Gemini がフォールバック待機",
      rustLabel: "Rust スキャンパス",
      rustValue: "5.68–5.82×",
      rustCaption: "エンドツーエンド使用量スキャン",
    },
    featuresEyebrow: "エージェントを使い倒す人のために",
    featuresTitle: "レートリミットの先を行くコントロールプレーン。",
    featuresSub:
      "Stego は実績ある T3 Code のオーケストレーションコアを保ちながら、アカウントプーリング、明示的な continuation、ネイティブ速度のローカル処理へと焦点を研ぎ澄ましています。",
    features: [
      {
        title: "マルチアカウントプール",
        body: "ワンクリックで既存の Claude Code、Codex、Gemini プロファイルをプールにまとめられます。Stego は分離された公式 CLI ホームを保ったまま、使用量ウィンドウ、クールダウン、ヘルス、スレッドアフィニティを追跡します。認証情報の抽出もトークンの再販もしません。",
      },
      {
        title: "プロバイダ横断フェイルオーバーチェイン",
        body: "あるプロバイダ系統の枠が尽きても、チェーンは Claude → Codex → Gemini と進み、フルコンテキストのポータブルハンドオフで作業を継続できます。タイムラインは各ホップの理由を示し、実行中のターンを黙って別アカウントへ移しません。",
      },
      {
        title: "Rust ネイティブのホットパス",
        body: "トランスクリプトスキャンはすでに Rust で動いています。記録済みの測定では、M1 scan-cache プッシュダウンにより Claude の使用量スキャンがエンドツーエンドで 5.68 倍、Codex が 5.82 倍高速化し、ワイヤーペイロードを以前のデーモン応答と比べて 82–90% 削減しました。結果は TypeScript の結果とバイト単位で正確に一致しました。",
      },
      {
        title: "より軽いデスクトップの方向性",
        body: "Tauri v2 がデスクトップの目的地です。ローカルコントロールプレーンと Rust プールデーモンを包む小さなネイティブシェルであり、継承した Electron アプリは移行が実証されるまでの互換レイヤーに留まります。",
      },
      {
        title: "すべてのサーフェスを維持",
        body: "現在は Web が主要な操作面で、デスクトップとモバイルの互換性は upstream アーキテクチャから引き継いでいます。ローカル、LAN、リモート制御は後付けではなく第一級です。",
      },
      {
        title: "核心はオープン",
        body: "最初のコミットから MIT。Stego は T3 Code の attribution を保存し、フォークの来歴を文書化し、Stego 自身のフォークも歓迎します。全体を使うのにホステッドロックインは不要です。",
      },
    ],
    performanceEyebrow: "感覚ではなく測定",
    performanceTitle: "ホットパスが痛む場所に Rust を。",
    performanceSub:
      "最初のネイティブな高速化は使用量/トランスクリプトスキャンパスです。M1 scan-cache プッシュダウンを通じてプロバイダ形状の JSONL セッションをスキャンし、プロダクションの TypeScript 読み取りパスとエンドツーエンドで比較しました。",
    performanceScanBarLabels: {
      typescriptBaseline: "TypeScript ベースライン",
      claudeScanCache: "scan-cache エンドツーエンド · Claude",
      codexScanCache: "scan-cache エンドツーエンド · Codex",
    },
    performanceMetrics: [
      {
        value: "5.68×",
        label: "Claude エンドツーエンド高速化",
        detail: "TypeScript ベースライン 142.8 ms → scan-cache パス 25.1 ms",
      },
      {
        value: "5.82×",
        label: "Codex エンドツーエンド高速化",
        detail: "TypeScript ベースライン 182.0 ms → scan-cache パス 31.3 ms",
      },
      {
        value: "82–90%",
        label: "ワイヤーペイロード削減",
        detail: "compact scan-cache row と以前の full-object デーモン応答の比較",
      },
      {
        value: "byte-exact",
        label: "結果の一致",
        detail: "デコードされた scan-cache row は TypeScript の結果とバイト単位で一致",
      },
    ],
    performanceNote:
      "ベンチマーク注意：プロバイダ形状の合成コーパス各約 52 MiB、i7-13700 搭載 Windows マシン、ウォームアップ後 3 回の計測の中央値。エンドツーエンドとは、デーモン転送と TypeScript 後処理を含む使用量/トランスクリプトスキャンパスを指します。スキャンエンジン単体のマイクロベンチマークでも、Claude の並列スキャンは最大 11.31×、Codex は 11.11× 高速で、ピーク RSS は Claude で 7.16×、Codex で 8.21× 低くなりましたが、これらはスキャンだけを測る副次的な数値です。クロスプラットフォームの保証ではなく方向性を示す値です。",
    performanceLink: "ベンチマークノートを読む",
    howEyebrow: "仕組み",
    howTitle: "まずプール。次にチェーン。魔法のアカウントはありません。",
    howSteps: [
      {
        title: "公式 CLI を接続",
        body: "Claude Code、Codex、Gemini のアカウントは、各ベンダーが管理する分離された CLI ホームに置いたままです。Stego はプロセスを監督するだけで、トークンを抽出したり認証情報ストアを複製したりしません。",
      },
      {
        title: "ワンクリックでプール作成",
        body: "アカウントが 2 つ以上あれば、Stego がそれらをプールにまとめられます。least-used、earliest-reset、round-robin、priority のルーティングを選び、ヘルスとクールダウンを確認できます。",
      },
      {
        title: "プロバイダをチェインで継続",
        body: "プールや個別アカウントをフェイルオーバーチェインに並べます。枯渇時にカーソルは前へだけ進み、ループは防がれ、プロバイダ間 continuation は最初からではなくコンテキストを引き継ぎます。",
      },
    ],
    installEyebrow: "実行する",
    installTitle: "リリースはパッケージ準備中。ソースは動かせます。",
    installBody:
      "ダウンロードボタンは実際のリリースアセットをすでに理解しますが、最初の Stego デスクトップリリースはまだ準備中です。今日 Stego を動かす正直な方法は、リポジトリから実行することです。",
    installCommands: [
      "git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git",
      "cd stego",
      "vp i",
      'vp run dev --home-dir "C:/path/to/.stego-dev-home"',
    ],
    installNote:
      "Windows のクイックスタート例です。macOS や Linux では任意の分離された Stego ホームディレクトリを使ってください。Git、Vite+ 経由の Node と pnpm、ネイティブ crate 用の Rust が必要です。",
    installReleases: "リリースを追う",
    installArchitecture: "アーキテクチャを読む",
    licenseEyebrow: "核心はオープン",
    licenseTitle: "MIT、そして正直な attribution。",
    licenseBody:
      "Stego は MIT ライセンスの T3 Code ソースコードを元にした、独立したコミュニティ保守のフォークです。元の著作権および許諾表示は保存されています。Stego は T3 Tools, Inc. と提携、後援、または承認されているものではありません。",
    licensePoints: [
      "Stego ソースツリーは MIT ライセンス",
      "元の T3 Code の著作権および許諾表示を保存",
      "独立したピクセル・ステゴサウルスブランドと商標の境界",
    ],
    licenseCta: "NOTICE.md を読む",
    licenseLicenseCta: "MIT ライセンスを読む",
    ctaTitle: "すべてのエージェントアカウントを働かせよう。",
    ctaSub:
      "リポジトリにスターを付け、最初のパッケージリリースを追うか、今日ソースから Stego を動かしてください。",
    ctaPrimary: "Stego をダウンロード",
    ctaSecondary: "GitHub でスター",
  },
};
