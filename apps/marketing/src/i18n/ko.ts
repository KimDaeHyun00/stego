import type { Messages } from "./en";

export const ko: Messages = {
  layout: {
    defaultTitle: "Stego",
    defaultDescription:
      "Stego는 여러 계정에 걸쳐 코딩 에이전트를 실행하는 오픈 소스 Rust 가속 컨트롤 플레인입니다.",
    socialImageAlt: "Stego: 코딩 에이전트용 멀티 계정 컨트롤 플레인의 픽셀 스테고사우루스 브랜드.",
    homeLabel: "Stego 홈",
    language: "언어",
    mitLicensed: "MIT 라이선스",
    unofficialFork: "T3 Code의 독립 포크",
    navFeatures: "기능",
    navPerformance: "성능",
    navInstall: "설치",
    navLicense: "라이선스",
    github: "GitHub",
    footerTagline: "독립적이고 커뮤니티가 유지하며 핵심은 언제나 오픈입니다.",
  },
  home: {
    title: "Stego | 코딩 에이전트를 위한 멀티 계정 컨트롤 플레인",
    description:
      "하나의 빠른 GUI에서 Claude Code, Codex, Gemini와 터미널 네이티브 에이전트를 실행하세요. 사용량 인식 계정 풀, 크로스 프로바이더 페일오버 체인, Rust 기반 로컬 성능을 제공합니다.",
    heroEyebrow: "T3 Code의 독립 MIT 포크",
    heroTitle: ["에이전트 계정은 많아도.", "조종석은 하나면 됩니다."],
    heroSub:
      "Stego는 Claude Code, Codex, Gemini와 터미널 네이티브 에이전트를 사용량 인식 계정 풀 위에서 오케스트레이션합니다. 크로스 프로바이더 페일오버 체인과 Rust 가속 로컬 코어로 작업이 멈추지 않게 합니다.",
    heroProof: ["사용량 인식 멀티 계정 풀", "Claude → Codex → Gemini 페일오버", "MIT 오픈 소스"],
    download: {
      generic: "Stego 다운로드",
      windows: "Windows용 다운로드",
      windowsArch: "Windows용 다운로드({arch})",
      macos: "macOS용 다운로드",
      macosArch: "macOS용 다운로드({arch})",
      linux: "Linux용 다운로드",
      linuxArch: "Linux용 다운로드({arch})",
      viewReleases: "릴리스 보기",
      github: "GitHub에서 스타",
      notePending:
        "데스크톱 패키징을 진행 중입니다. 첫 에셋이 올라오기 전까지는 정직하게 GitHub 릴리스 페이지로 이동합니다.",
      noteDirect: "{version} · 직접 다운로드",
      noteFallback: "최신 릴리스에 맞는 에셋이 아직 없어 릴리스 페이지로 이동합니다.",
      noteError: "최신 릴리스를 확인하지 못해 릴리스 페이지로 이동합니다.",
      allPlatforms: "모든 플랫폼",
      directDownload: "직접 에셋",
      releasesPage: "릴리스 페이지",
      unavailable: "최신 릴리스에 없음",
    },
    visual: {
      poolTitle: "Claude 풀",
      poolCaption: "격리된 공식 CLI 프로필 3개",
      accountOne: "회사 계정 · 42% 사용",
      accountTwo: "개인 계정 · 14:00에 쿨다운 종료",
      accountThree: "백업 계정 · 사용 가능",
      chainTitle: "페일오버 체인",
      chainStepOne: "Claude 풀 소진",
      chainStepTwo: "Codex가 컨텍스트를 이어 받음",
      chainStepThree: "Gemini가 다음 fallback으로 대기",
      rustLabel: "Rust 스캔 경로",
      rustValue: "5.68–5.82×",
      rustCaption: "엔드투엔드 사용량 스캔",
    },
    featuresEyebrow: "에이전트를 몰아쓰는 사람들을 위해",
    featuresTitle: "레이트 리밋도 비켜 가는 컨트롤 플레인.",
    featuresSub:
      "Stego는 검증된 T3 Code 오케스트레이션 코어를 유지하면서, 계정 풀링과 명확한 continuation, 네이티브 수준의 로컬 작업 속도에 집중해 날카롭게 다듬었습니다.",
    features: [
      {
        title: "멀티 계정 풀",
        body: "클릭 한 번이면 기존 Claude Code, Codex, Gemini 프로필을 하나의 풀로 묶을 수 있습니다. Stego는 격리된 공식 CLI 홈을 유지한 채 사용량 윈도우와 쿨다운, 상태, 스레드 친화성을 추적합니다. 자격 증명을 추출하지도, 토큰을 재판매하지도 않습니다.",
      },
      {
        title: "크로스 프로바이더 페일오버 체인",
        body: "한 프로바이더 계열의 한도가 소진되면 Claude → Codex → Gemini 순서로 이어지는 체인이 전체 컨텍스트 핸드오프로 작업을 계속할 수 있습니다. 타임라인에서 모든 이동 이유를 설명하고, 진행 중인 턴을 몰래 다른 계정으로 옮기지 않습니다.",
      },
      {
        title: "Rust 네이티브 핫 패스",
        body: "트랜스크립트 스캔은 이미 Rust에서 실행됩니다. 기록된 측정에서 M1 scan-cache 푸시다운은 Claude 사용량 스캔을 엔드투엔드로 5.68배, Codex 사용량 스캔을 5.82배 빠르게 만들었고, 와이어 페이로드를 이전 데몬 응답보다 82–90% 줄였습니다. 결과는 TypeScript 결과와 바이트 단위로 정확히 일치했습니다.",
      },
      {
        title: "더 가벼운 데스크톱 방향",
        body: "Tauri v2가 데스크톱의 목표입니다. 로컬 컨트롤 플레인과 Rust 풀 데몬을 감싸는 작은 네이티브 셸이며, 기존 Electron 앱은 전환이 검증되는 동안 호환성 유지용으로만 남습니다.",
      },
      {
        title: "모든 surface 유지",
        body: "현재는 웹이 주요 컨트롤 surface이며, 데스크톱과 모바일 호환성은 upstream 아키텍처에서 이어받아 유지합니다. 로컬, LAN, 원격 제어도 나중에 얹은 기능이 아니라 일등 시민입니다.",
      },
      {
        title: "핵심은 오픈",
        body: "첫 커밋부터 MIT입니다. Stego는 T3 Code의 attribution을 보존하고 포크 출처를 문서화하며, Stego 자신의 포크도 환영합니다. 전체를 사용하는 데 호스티드 lock-in은 필요 없습니다.",
      },
    ],
    performanceEyebrow: "감이 아니라 측정",
    performanceTitle: "핫 패스가 아픈 곳에 Rust를.",
    performanceSub:
      "첫 네이티브 성능 개선은 사용량/트랜스크립트 스캔 경로입니다. M1 scan-cache 푸시다운을 거쳐 provider 형태의 JSONL 세션을 스캔하고, 프로덕션 TypeScript 읽기 경로와 엔드투엔드로 비교했습니다.",
    performanceScanBarLabels: {
      typescriptBaseline: "TypeScript 기준선",
      claudeScanCache: "scan-cache 엔드투엔드 · Claude",
      codexScanCache: "scan-cache 엔드투엔드 · Codex",
    },
    performanceMetrics: [
      {
        value: "5.68×",
        label: "Claude 엔드투엔드 속도 향상",
        detail: "TypeScript 기준선 142.8 ms → scan-cache 경로 25.1 ms",
      },
      {
        value: "5.82×",
        label: "Codex 엔드투엔드 속도 향상",
        detail: "TypeScript 기준선 182.0 ms → scan-cache 경로 31.3 ms",
      },
      {
        value: "82–90%",
        label: "와이어 페이로드 감소",
        detail: "compact scan-cache row와 이전 full-object 데몬 응답의 비교",
      },
      {
        value: "byte-exact",
        label: "결과 일치",
        detail: "디코딩된 scan-cache row가 TypeScript 결과와 정확히 일치",
      },
    ],
    performanceNote:
      "벤치마크 유의점: 제공자 형태의 합성 코퍼스 각각 약 52 MiB, i7-13700 기반 Windows 머신, 워밍업 후 3회 측정의 중앙값입니다. 엔드투엔드는 데몬 전송과 TypeScript 후처리를 포함한 사용량/트랜스크립트 스캔 경로를 뜻합니다. 스캔 엔진만 따로 측정한 마이크로벤치마크에서는 Claude 병렬 스캔이 최대 11.31×, Codex가 11.11× 빨랐고, 최대 RSS는 Claude에서 7.16×, Codex에서 8.21× 더 낮았습니다. 다만 이는 스캔 구간만 측정한 보조 수치입니다. 플랫폼 전반의 보장이 아니라 방향성을 보여주는 수치입니다.",
    performanceLink: "벤치마크 노트 읽기",
    howEyebrow: "작동 방식",
    howTitle: "풀이 먼저. 체인은 다음. 마법 같은 계정은 없습니다.",
    howSteps: [
      {
        title: "공식 CLI 연결",
        body: "Claude Code, Codex, Gemini 계정은 각 벤더가 관리하는 격리된 CLI 홈에 그대로 둡니다. Stego는 프로세스를 감독할 뿐 토큰을 추출하거나 자격 증명 저장소를 복제하지 않습니다.",
      },
      {
        title: "클릭 한 번으로 풀 생성",
        body: "계정이 두 개 이상 있으면 Stego가 이를 하나의 풀로 묶을 수 있습니다. least-used, earliest-reset, round-robin, priority 라우팅 중 선택하고 상태와 쿨다운을 직접 확인하세요.",
      },
      {
        title: "프로바이더를 체인으로 연결",
        body: "풀이나 개별 계정을 페일오버 체인으로 순서대로 배열합니다. 한도 소진 시 커서는 앞으로만 이동하고, 루프는 차단되며, 크로스 프로바이더 continuation은 처음부터 다시 시작하지 않고 컨텍스트를 이어갑니다.",
      },
    ],
    installEyebrow: "실행하기",
    installTitle: "릴리스를 패키징 중입니다. 소스는 지금 실행할 수 있습니다.",
    installBody:
      "다운로드 버튼은 실제 릴리스 에셋을 이미 이해하지만, 첫 Stego 데스크톱 릴리스는 아직 준비 중입니다. 지금 Stego를 실행하는 정직한 방법은 저장소에서 직접 실행하는 것입니다:",
    installCommands: [
      "git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git",
      "cd stego",
      "vp i",
      'vp run dev --home-dir "C:/path/to/.stego-dev-home"',
    ],
    installNote:
      "Windows 빠른 시작 예시입니다. macOS나 Linux에서는 원하는 격리된 Stego 홈 디렉터리를 사용하세요. Git, Vite+를 통한 Node와 pnpm, 네이티브 crate용 Rust가 필요합니다.",
    installReleases: "릴리스 따라가기",
    installArchitecture: "아키텍처 읽기",
    licenseEyebrow: "핵심은 오픈",
    licenseTitle: "MIT, 그리고 정직한 attribution.",
    licenseBody:
      "Stego는 MIT 라이선스의 T3 Code 소스 코드를 바탕으로 한 독립적이고 커뮤니티가 유지하는 포크입니다. 원래의 저작권 및 허가 고지는 그대로 보존됩니다. Stego는 T3 Tools, Inc.와 제휴하거나 후원 또는 승인을 받지 않습니다.",
    licensePoints: [
      "Stego 소스 트리의 MIT 라이선스",
      "원래 T3 Code 저작권 및 허가 고지 보존",
      "독립적인 픽셀 스테고사우루스 브랜드와 상표 경계",
    ],
    licenseCta: "NOTICE.md 읽기",
    licenseLicenseCta: "MIT 라이선스 읽기",
    ctaTitle: "모든 에이전트 계정을 일하게 만드세요.",
    ctaSub:
      "저장소에 스타를 누르고, 첫 패키지 릴리스를 따라가거나, 지금 소스에서 Stego를 실행해 보세요.",
    ctaPrimary: "Stego 다운로드",
    ctaSecondary: "GitHub에서 스타",
  },
};
