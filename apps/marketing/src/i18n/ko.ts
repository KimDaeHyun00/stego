import type { Messages } from "./en";

export const ko: Messages = {
  layout: {
    defaultTitle: "Stego",
    defaultDescription:
      "Stego는 Claude Code, Codex, Antigravity, Grok Build 같은 코딩 에이전트를 내 컴퓨터에서 한곳에 모아 쓰는 작업 공간입니다. 에이전트와 직접 코딩하거나 봇 팀에게 일을 맡기세요. 한 계정의 사용량이 다 차면 다른 계정이 이어받습니다.",
    socialImageAlt: "별이 빛나는 밤하늘 아래 Stego와 펠트 봇 여섯 마리",
    homeLabel: "Stego 홈",
    language: "언어",
    mitLicensed: "MIT 라이선스",
    unofficialFork: "T3 Code의 독립 포크",
    navTour: "둘러보기",
    navLimits: "사용량 한도",
    navFeatures: "기능",
    navPerformance: "성능",
    navNews: "새로워진 점",
    navInstall: "다운로드",
    navLicense: "라이선스",
    navMenu: "메뉴",
    github: "GitHub",
    footerGuide: "사용 안내서",
    footerReleases: "릴리스",
    footerArchitecture: "구조",
    footerBrand: "브랜드",
    footerTagline: "독립적으로, 커뮤니티가 관리하며, 핵심은 언제나 열려 있습니다.",
  },
  home: {
    title: "Stego | 여러 코딩 에이전트, 하나의 작업 공간.",
    description:
      "Claude Code, Codex, Antigravity, Grok Build를 내 컴퓨터에서 한곳에 모아 쓰는 작업 공간 Stego입니다. 대화 하나로 봇 팀을 이끌고, 사용량이 다 차도 이어서 일하고, 무엇을 했는지 확인하세요.",
    heroTitle: ["여러 코딩 에이전트,", "하나의 작업 공간."],
    heroSub: [
      "Claude Code, Codex, Antigravity, Grok Build를 한곳에서 쓰세요.",
      "직접 코딩하거나, 봇 팀에게 일을 맡기세요.",
    ],
    heroPrimary: "Stego 다운로드",
    heroSecondary: "화면 둘러보기",
    friends: {
      hint: "봇을 눌러 인사해 보세요",
      mochi: { action: "모찌 깨우기", reply: "모찌: 나 안 잤어!" },
      stego: { action: "스테고에게 인사하기", reply: "스테고: 오늘은 뭘 만들까?" },
      pico: { action: "피코에게 인사하기", reply: "피코: 내가 한번 볼게!" },
    },
    pauseMotion: "움직임 멈추기",
    playMotion: "움직임 재생",
    providersAria: "Stego가 한곳에 모으는 에이전트",
    tour: {
      title: "Stego를 둘러보세요",
      intro: "배포된 앱의 실제 화면입니다. 봇을 누르면 그림이 바뀝니다.",
      zoom: "크게 보기",
      note: "Stego v0.19.0에서 찍었습니다. 프로젝트와 대화, 시험 결과는 예시입니다.",
      scenes: {
        chart: {
          label: "조직도",
          caption:
            "모든 프로젝트를 맡는 마스터 하나, 프로젝트마다 캡틴 하나, 그 아래에 봇들이 있습니다. 봇마다 다른 AI를 쓸 수 있고, 카드를 끌어 자리를 바꿉니다.",
          alt: "마스터 하나, 캡틴 셋, 봇 여섯이 저마다 쓰는 AI와 함께 보이는 조직도",
        },
        chat: {
          label: "대화",
          caption:
            "마스터에게 할 일을 말하세요. 결과는 자기 말투로 알려 주고, 승인할 계획과 일하는 중인 팀은 대화 아래에 보여 줍니다.",
          alt: "할인권 버그를 고쳤다고 알리는 마스터, 승인을 기다리는 계획, 일하는 중인 스웜",
        },
        swarm: {
          label: "실시간 스웜",
          caption:
            "한 팀이 같은 폴더에서 일하며 서로 묻고 답합니다. 누가 일하고 누가 기다리는지, 누가 누구와 이야기하는지 그래프로 보입니다.",
          alt: "캡틴 아래 만드는 봇 셋과 확인하는 봇 둘, 둘이 주고받는 글이 보이는 스웜 그래프",
        },
        code: {
          label: "코드",
          caption:
            "에이전트와 직접 코딩하세요. 작업 목록이 대화 옆에 있고, 그 아래에 브랜치와 바뀐 줄 수가 보입니다.",
          alt: "다섯 단계 중 셋을 끝낸 작업 목록이 옆에 보이는 코딩 대화",
        },
        record: {
          label: "작업 기록",
          caption:
            "부탁한 일이 체크리스트 하나에 모입니다. 얼마나 했는지, 결과가 무엇인지 보고, 그 대화로 바로 돌아갈 수 있습니다.",
          alt: "지금 하는 일과 끝난 일, 자세히 펼친 항목 하나가 보이는 작업 기록",
        },
        characters: {
          label: "캐릭터",
          caption:
            "봇마다 펠트 캐릭터 21종 중 하나를 골라 주세요. 일할 때와 승인을 기다릴 때 표정이 달라집니다.",
          alt: "걷는 공룡 미리보기와 21종의 캐릭터 선택 화면",
        },
      },
    },
    demo: {
      title: "사용량이 다 차면 어떻게 되나요?",
      sub: "Claude 계정 두 개와 Codex 계정 하나를 연결한 예입니다.",
      note: "따로 설정할 것은 없습니다. 끄려면 설정 → 스레드 → 사용량 한도로 가세요. 순서를 직접 정하려면 계정 풀과 자동 전환 체인을 만드세요.",
      playLabel: "재생",
      pauseLabel: "일시 정지",
      activeText: "일하는 중",
      waitingText: "대기",
      exhaustedText: "다 참",
      poolLabel: "계정",
      steps: [
        {
          label: "Claude A가 일합니다",
          title: "스레드는 쓰던 계정에 머뭅니다",
          caption:
            "새 메시지도 같은 계정으로 갑니다. 그래서 제공자의 프롬프트 캐시를 계속 쓸 수 있습니다.",
          status: "Claude A가 일하는 중",
        },
        {
          label: "Claude A가 다 차면",
          title: "Claude B가 같은 모델로 이어서 일합니다",
          caption:
            "같은 모델을 쓸 수 있는 내 다른 계정을 먼저 찾습니다. 하던 세션을 그대로 잇는 경우가 많습니다.",
          status: "Claude A가 다 참, Claude B가 이어서 일하는 중",
        },
        {
          label: "Claude 계정이 모두 차면",
          title: "Codex가 대화를 읽고 이어받습니다",
          caption:
            "다음 AI는 지금까지의 대화를 글로 받고, 왜 옮겼는지 스레드에 한 줄로 남습니다. 모든 계정이 찼으면 가장 먼저 풀리는 때에 이어 갑니다.",
          status: "Codex A가 대화를 이어받음",
        },
      ],
    },
    features: {
      title: "Stego로 할 수 있는 일",
      sub: "하나하나 쓰는 방법은 영어로 된 사용 안내서에 있습니다.",
      guide: "사용 안내서 열기",
      groups: [
        {
          name: "팀으로 일하는 봇",
          items: [
            {
              name: "마스터와 캡틴",
              body: "마스터 하나에게 할 일을 말하세요. 그 프로젝트의 캡틴이 받아서 아래 봇에게 나눠 줍니다.",
            },
            {
              name: "실시간 스웜",
              body: "한 목표를 두고 최대 16명이 같은 폴더에서 함께 일합니다. 게시판에서 서로 묻고 답하고, 언제든 끼어들 수 있습니다.",
            },
            {
              name: "기억과 말투",
              body: "봇이 기억하려는 것은 승인해야 저장되고, 나중에 되돌릴 수 있습니다. 소식은 자기 말투로 전해 줍니다.",
            },
          ],
        },
        {
          name: "확인할 수 있는 일",
          items: [
            {
              name: "작업 순서표",
              body: "어떤 AI든 같은 순서로 일합니다. 작은 일은 바로 하고, 그보다 큰 일은 목표와 할 일을 정해서 한 뒤 확인합니다. 코드를 고치고 아무것도 돌려 보지 않으면 한 번 되돌려 보냅니다.",
            },
            {
              name: "작업 기록",
              body: "부탁한 일과 진행 상태, 결과가 체크리스트 하나에 모입니다. 보낸 링크도 왜 보냈는지와 함께 남습니다.",
            },
            {
              name: "작업 규칙",
              body: "“앞으로는”이라고 말하면, 앞으로도 그렇게 할지 카드가 묻습니다. 일을 시작하기 전에 얼마나 물어볼지도 고를 수 있습니다.",
            },
          ],
        },
        {
          name: "메시지 하나로 더 많은 일",
          items: [
            {
              name: "여러 AI에 나눠 맡기기",
              body: "누가 무엇을 할지 적어 보내세요. 각 일은 정확히 그 AI가 하고, 답은 하나로 모입니다.",
            },
            {
              name: "그림과 짧은 영상",
              body: "페이지에 필요한 그림은 Codex에서 쓰는 ChatGPT 요금제로 그리고, 소리 없는 짧은 영상은 내 컴퓨터에서 만듭니다.",
            },
            {
              name: "Stego 명령어",
              body: "/stgswarm, /stgplan, /stgreview, /stggrill-me를 각 AI의 원래 명령어와 나란히 씁니다.",
            },
          ],
        },
        {
          name: "내 계정, 내 컴퓨터",
          items: [
            {
              name: "미리 보는 사용량",
              body: "계정마다 한도를 얼마나 썼는지, 멈춘 뒤가 아니라 긴 작업을 시작하기 전에 봅니다.",
            },
            {
              name: "다른 기기에서도",
              body: "다른 컴퓨터나 휴대폰의 브라우저에서 하던 스레드를 이어 갑니다. 먼저 네트워크 접속을 켜 두면 됩니다.",
            },
            {
              name: "내 컴퓨터에서 실행",
              body: "코드와 메시지는 내 컴퓨터에서 고른 AI로 바로 갑니다. Stego는 MIT 라이선스로 공개된 오픈 소스입니다.",
            },
          ],
        },
      ],
    },
    performance: {
      title: "얼마나 빨라졌나",
      sub: "Windows 11 PC 한 대(Intel i7-13700)에서 고치기 전과 후를 잰 중앙값입니다. 만들어 낸 대화와 저장소 사본으로 쟀습니다. 다른 컴퓨터에서는 값이 다릅니다.",
      before: "전",
      after: "후",
      legend: "‘전’ 막대는 늘 끝까지 차 있습니다. 파란 막대가 짧을수록 많이 빨라진 것입니다.",
      seconds: "{n}초",
      source: "잰 방법 보기",
      highlights: {
        growingAnswer: "파일 링크가 많은 긴 답변에서 글이 한 번 늘 때마다",
        toolServers: "느린 도구 서버 8개를 쓰는 Claude 대화를 이어 갈 때",
        savePoint: "손대지 않은 저장소가 3개일 때 답변 뒤의 저장 지점",
      },
      groups: {
        app: "앱 화면",
        conversations: "긴 대화",
        git: "Git",
        rust: "Rust로 옮긴 부분",
      },
      rows: {
        growingAnswer: {
          label: "파일 링크가 많은 100KB 답변이 길어질 때, 글이 한 번 늘 때마다",
          detail:
            "실제 메시지 화면을 배포용 React로 빌드해 창 없는 브라우저에서 쟀습니다. 10KB 답변은 6.1 → 1.3 ms입니다. 일반 문단은 원래 빨랐고 그대로입니다.",
        },
        openConversation: {
          label: "긴 대화를 누르고 글이 보일 때까지",
          detail:
            "짧은 대화는 122 → 61 ms입니다. 대화 위에 마우스를 잠깐 올려 두었다가 누르면 앱이 이미 불러온 뒤라서 차이가 없습니다.",
        },
        toolServers: {
          label: "느린 로컬 도구 서버 8개를 쓰는 Claude 대화를 이어 갈 때",
          detail:
            "켜지는 데 2초 걸리는 시험용 서버로, 첫 요청이 나갈 때까지를 쟀습니다. 서버가 3개 이하이거나 프로세서가 8개보다 적으면 그대로입니다.",
        },
        firstVisit: {
          label: "40 ms 떨어진 다른 기기의 브라우저에서 처음 열 때",
          detail:
            "40 ms 늦게 닿는 연결로 다섯 번씩 열었습니다. 같은 PC에서 처음 켜는 시간은 그대로입니다.",
        },
        afterAnswer: {
          label: "3,000번 주고받은 대화에서 답변이 끝날 때마다 하는 읽기",
          detail:
            "디스크에서 처음 읽을 때의 값입니다. Windows가 이미 메모리에 올려 둔 파일이면 66 → 3.2 ms입니다. 200번 주고받은 대화는 40 → 15 ms입니다.",
        },
        beforeWriting: {
          label: "에이전트가 3,000번 주고받은 대화에 글을 보내기 전에 하는 확인",
          detail:
            "디스크에서 처음 읽을 때의 값입니다. Windows가 이미 메모리에 올려 둔 파일이면 125 → 2.0 ms입니다. 200번 주고받은 대화는 54 → 7.8 ms입니다.",
        },
        handOver: {
          label: "1,000번 주고받은 대화를 다른 계정에 넘기려고 읽을 때",
          detail:
            "109MB짜리 대화입니다. 서버 메모리는 약 1GB에서 0.37GB로 줄었습니다. 마지막 30~50번만 넘길 때는 빨라지지 않습니다.",
        },
        savePoint: {
          label: "답변 뒤에 남기는 저장 지점, 손대지 않은 저장소가 3개인 프로젝트",
          detail:
            "Git을 22번 켜던 것이 11번이 됐습니다. 커밋이 없는 새 프로젝트는 2.7 → 0.4초입니다. 답변 하나가 바뀐 것을 모두 되돌리면 0.2~0.4초 더 걸립니다.",
        },
        manyPacks: {
          label: "같은 일, Git 묶음 파일이 625개 쌓인 저장소",
          detail:
            "색인 파일 하나를 더할 뿐 묶음 파일은 건드리지 않습니다. 묶음이 적으면 줄어드는 시간도 적습니다.",
        },
        changedFiles: {
          label: "파일이 35,816개인 저장소에서 바뀐 파일과 줄 수 읽기",
          detail:
            "파일 세 개를 고친 상태입니다. 파일 230개인 저장소는 465 → 163 ms입니다. 새 파일도 있으면 큰 저장소에서 1.5 → 1.0초입니다.",
        },
        knownRepositories: {
          label: "이미 아는 저장소 8개를 다시 확인할 때",
          detail:
            "Git을 24번 켜던 것이 한 번도 켜지 않게 됐습니다. Stego를 켜고 처음 확인하는 시간은 그대로입니다.",
        },
        claudeHistory: {
          label: "사용량 화면에 쓸 Claude 기록 52MiB 읽기",
          detail:
            "만들어 낸 기록으로, 한 번 돌려 본 뒤 세 번 잰 중앙값입니다. 결과는 마지막 글자까지 같습니다.",
        },
        codexHistory: {
          label: "같은 일, Codex 기록",
          detail:
            "만들어 낸 기록 51MiB로, 한 번 돌려 본 뒤 세 번 잰 중앙값입니다. 결과는 마지막 글자까지 같습니다.",
        },
        terminal: {
          label: "터미널 출력이 보일 때까지",
          detail: "무거운 답변을 처리할 때 메인 스레드의 CPU 사용도 64~79% 줄었습니다.",
        },
      },
    },
    news: {
      title: "새로워진 점",
      sub: "v0.3 이후에 나온 모든 버전입니다. 버전을 누르면 릴리스 노트가 열립니다.",
      older: "이전 버전 더 보기",
      all: "모든 릴리스",
    },
    install: {
      title: "Stego 다운로드",
      sub: "데스크톱 앱을 받거나, 서버에 한 줄로 설치하거나, 소스에서 직접 빌드하세요.",
      appTitle: "데스크톱 앱",
      appBody: "한 번 설치하면 새 버전은 앱이 스스로 찾습니다.",
      notes: [
        "Debian과 Ubuntu는 .deb 파일도 쓸 수 있습니다.",
        "Windows 설치 파일에는 아직 서명이 없어서 처음 열 때 경고가 나올 수 있습니다. 받은 파일이 맞는지는 SHA256SUMS로 확인할 수 있습니다.",
        "macOS, ARM, 휴대폰용 파일은 아직 없습니다. 이 기기들에서는 소스에서 빌드하세요.",
      ],
      allFiles: "이 버전의 모든 파일",
      cliTitle: "서버와 명령줄",
      cliBody:
        "서버에서 쓰거나, 데스크톱 앱 없이 브라우저로 쓸 때 설치하세요. Node도 컴파일러도 필요 없습니다. 켤 때는 `stego`, 새 버전을 받을 때는 `stego update`를 쓰세요.",
      cliGuide: "명령 전체 보기(영어)",
      sourceTitle: "소스에서 실행",
      sourceBody:
        "홈 폴더는 비어 있는 폴더면 어디든 됩니다. Git, Vite+(Node와 pnpm을 함께 가져옵니다), Rust가 필요합니다.",
      architecture: "구조 읽어 보기",
      copy: "복사",
      copied: "복사됨",
      copyFailed: "복사 실패. 직접 선택해 복사하세요",
    },
    download: {
      generic: "Stego 다운로드",
      windows: "Windows용 다운로드",
      windowsArch: "Windows용 다운로드({arch})",
      macos: "macOS용 다운로드",
      macosArch: "macOS용 다운로드({arch})",
      linux: "Linux용 다운로드",
      linuxArch: "Linux용 다운로드({arch})",
      viewReleases: "릴리스 보기",
      notePending: "GitHub에서 최신 릴리스를 확인할 수 있습니다.",
      noteDirect: "{version} · 직접 다운로드",
      noteFallback: "이 기기에 맞는 파일은 아직 없습니다. 소스에서 빌드할 수 있습니다.",
      noteError: "최신 릴리스를 확인하지 못했습니다. GitHub에서 직접 확인하세요.",
      directDownload: "다운로드",
      releasesPage: "릴리스 페이지",
      unavailable: "릴리스 목록 보기",
    },
    license: {
      title: "오픈 소스와 라이선스",
      paragraphs: [
        "Stego는 MIT 라이선스로 공개된 T3 Code를 바탕으로 만든 독립 프로젝트입니다. 원저작권과 라이선스 표시를 그대로 두며, T3 Tools, Inc.의 제휴나 후원을 받지 않습니다.",
        "MIT 라이선스는 소스 코드에 적용됩니다. Stego 이름과 픽셀 스테고사우루스는 프로젝트의 상표입니다.",
      ],
      signoff: "Stego maintainers",
      signoffRole: "커뮤니티 포크 · MIT 소스",
      notice: "NOTICE.md 읽기",
      mit: "MIT 라이선스 읽기",
    },
  },
};
