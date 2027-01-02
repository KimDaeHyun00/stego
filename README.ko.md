<p align="center">
  <img src="./assets/brand/bots-banner.webp" alt="별이 빛나는 밤하늘 아래 Stego와 펠트 봇 여섯 마리" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | 한국어 | <a href="./README.ja.md">日本語</a> | <a href="./README.zh.md">中文</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="라이선스: MIT" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <a href="https://github.com/KimDaeHyun00/stego/releases"><img alt="최신 릴리스" src="https://img.shields.io/github/v/release/KimDaeHyun00/stego?color=346bf1" /></a>
  <img alt="핵심: Rust + TypeScript" src="https://img.shields.io/badge/core-Rust%20%2B%20TypeScript-4f7cff.svg" />
</p>

# Stego

**Stego는 Claude Code, Codex, Antigravity, Grok Build, OpenCode 같은 코딩 에이전트를 내 컴퓨터에서 한곳에 모아 쓰는 작업 공간입니다.** 에이전트와 직접 코딩하거나, 봇 팀에게 일을 맡기세요. 한 계정의 사용량이 다 차면 다른 계정이 하던 일을 이어받습니다.

[홈페이지](https://kimdaehyun00.github.io/stego/ko/) · [다운로드](https://github.com/KimDaeHyun00/stego/releases/latest) · [사용 안내서(영어)](./docs/user/README.md) · [v0.3 이후 달라진 점](#v03-이후-달라진-점)

![마스터 하나, 캡틴 셋, 그 아래 봇들이 저마다 다른 AI로 일하는 조직도](./apps/marketing/public/bots/ko/chart.webp)

_Stego v0.19.0의 실제 화면입니다. 프로젝트와 대화, 시험 결과는 예시입니다._

> Stego는 MIT 라이선스로 공개된 T3 Code에서 갈라져 나와 커뮤니티가 관리하는 독립 프로젝트입니다. T3 Tools, Inc.와 제휴하지 않았고 보증도 받지 않습니다. [NOTICE.md](./NOTICE.md)와 [TRADEMARK.md](./TRADEMARK.md)를 참고하세요.

## 할 수 있는 일

### 사용량이 다 차도 멈추지 않습니다

스레드나 봇의 작업이 사용량 한도에 닿으면, 따로 설정하지 않아도 이어서 일합니다. 같은 모델을 쓸 수 있는 다른 계정을 먼저 찾고, 없으면 미리 정해 둔 대체 모델, 그다음에 다른 모델과 다른 AI를 찾습니다.

- 다른 AI로 넘어가면 그 AI가 지금까지의 대화를 글로 읽습니다. 어디서 어디로 왜 옮겼는지 스레드에 한 줄로 남습니다.
- 모든 계정이 찼으면 스레드는 가장 먼저 풀리는 때에 이어 갑니다. 봇의 작업은 거기서 끝나고, 언제 풀리는지 알려 줍니다.
- 쓴 만큼 요금이 나가는 계정은 스스로 고르지 않습니다.
- 끄려면 **설정 → 스레드 → 사용량 한도**로 가세요. 순서를 직접 정하려면 [계정 풀과 자동 전환 체인](#계정-풀과-자동-전환-체인)을 만드세요.

### 대화 하나로 팀 전체를 이끕니다

- **마스터 하나, 프로젝트마다 캡틴 하나.** 마스터에게 할 일을 말하면 그 프로젝트의 캡틴이 받아서 아래 봇에게 나눠 줍니다. 봇마다 다른 AI를 쓸 수 있고, 조직도에서 카드를 끌어 자리를 바꿉니다.
- **실시간 스웜.** 캡틴에게 `/stgswarm`과 목표를 보내면 한 팀이 같은 폴더에서 함께 일합니다. 한꺼번에 최대 16명까지 일하고, 서로 게시판에서 묻고 답합니다. 누가 누구와 이야기하는지 보고, 아무에게나 말을 걸고, 잠시 멈출 수 있습니다.
- **기억하고, 자기 말투로 말하는 봇.** 봇이 기억하거나 배우려는 것은 승인해야 저장되고, 나중에 되돌릴 수 있습니다. 소식은 자기 말투로 전해 줍니다. 펠트 캐릭터 21종 중에 고를 수 있습니다.

<a href="./apps/marketing/public/bots/ko/chat.webp"><img src="./apps/marketing/public/bots/ko/chat.webp" width="49%" alt="할인권 버그를 고쳤다고 알리는 마스터, 승인을 기다리는 계획, 일하는 중인 스웜" /></a> <a href="./apps/marketing/public/bots/ko/swarm.webp"><img src="./apps/marketing/public/bots/ko/swarm.webp" width="49%" alt="누가 일하고 누가 기다리며 누구와 이야기하는지 보여 주는 스웜 그래프" /></a>

### 무엇을 했는지, 확인은 했는지 보입니다

- **작업 순서표.** 어떤 AI든 같은 순서로 일합니다. 작은 일은 바로 하고, 보통 일은 목표와 할 일을 정해서 한 뒤 확인하고, 큰 일은 연결해 둔 다른 AI가 있으면 한 번 더 봅니다. 코드를 고친 뒤 아무것도 돌려 보지 않고 끝내면 Stego가 한 번만 되돌려 보냅니다. 처음부터 켜져 있고, **설정 → 실험 기능**에서 끌 수 있습니다. 지금까지 확인한 것은 이렇습니다. 연습 프로젝트에서 170번 비교했을 때 작은 일이 눈에 띄게 느려지지 않았습니다. 결과가 더 좋아진다는 증거는 아직 없습니다.
- **작업 기록.** 부탁한 일과 진행 상태, 결과가 체크리스트 하나에 모입니다. 보낸 링크도 왜 보냈는지와 함께 남습니다.
- **작업 규칙.** "앞으로는 항상 시험부터 써 줘"라고 말하면, 앞으로도 그렇게 할지 카드가 묻습니다. 일을 시작하기 전에 얼마나 물어볼지도 고를 수 있습니다.

<a href="./apps/marketing/public/bots/ko/code.webp"><img src="./apps/marketing/public/bots/ko/code.webp" width="49%" alt="다섯 단계 중 셋을 끝낸 작업 목록이 옆에 보이는 코딩 대화" /></a> <a href="./apps/marketing/public/bots/ko/record.webp"><img src="./apps/marketing/public/bots/ko/record.webp" width="49%" alt="지금 하는 일과 끝난 일, 자세히 펼친 항목 하나가 보이는 작업 기록" /></a>

### 메시지 하나로 더 많은 일을 합니다

- **여러 AI에 나눠 맡기기.** "안티그래비티는 README 오타를 찾고, 클로드는 Opus로 테스트 목록을 정리해 줘." 각 일은 정확히 그 AI가 하고, 답은 하나로 모입니다.
- **그림과 영상.** 페이지에 필요한 그림은 Codex에 로그인한 ChatGPT 계정이 그립니다. 그 요금제의 사용량을 쓰고 따로 결제되지 않습니다. 소리 없는 짧은 영상은 내 컴퓨터에서 바로 만듭니다.
- **Stego 명령어.** `/stgswarm`, `/stgplan`, `/stgreview`, `/stggrill-me`를 각 AI의 원래 명령어와 나란히 씁니다.
- **대화 옆에서 여는 파일과 링크.** 그림, PDF, 웹 페이지가 대화 옆 패널에서 열립니다.

자세한 내용은 [사용 안내서(영어)](./docs/user/README.md)에 있습니다: [봇](./docs/user/bots.md), [실시간 스웜](./docs/user/live-swarms.md), [사용량 한도](./docs/user/usage.md#when-an-account-is-used-up), [작업 기록](./docs/user/work-record.md), [작업 규칙](./docs/user/work-rules.md).

## 얼마나 빠른가

Windows 11 PC 한 대(Intel i7-13700)에서 고치기 전과 후를 잰 중앙값입니다. 만들어 낸 대화와 저장소 사본으로 쟀습니다. 링크를 누르면 재는 방법, 빨라지지 않은 경우, 한계를 볼 수 있습니다. 다른 컴퓨터에서는 값이 다릅니다.

| 시간이 걸리는 일                                                |     전 |         후 | 버전                                                      |
| --------------------------------------------------------------- | -----: | ---------: | --------------------------------------------------------- |
| 파일 링크가 많은 100KB 답변이 길어질 때, 글이 한 번 늘 때마다   | 121 ms | **5.4 ms** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/67)  |
| 긴 대화를 누르고 글이 보일 때까지                               | 209 ms | **147 ms** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/72)  |
| 느린 로컬 도구 서버 8개를 쓰는 Claude 대화를 이어 갈 때         |  6.6초 |  **2.5초** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/65)  |
| 40 ms 떨어진 다른 기기의 브라우저에서 처음 열 때                |  1.5초 |  **0.6초** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/85)  |
| 3,000번 주고받은 대화에서 답변이 끝날 때마다 하는 읽기          | 276 ms |  **13 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/112) |
| 에이전트가 3,000번 주고받은 대화에 글을 보내기 전에 하는 확인   | 524 ms | **7.3 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/113) |
| 1,000번 주고받은 대화를 다른 계정에 넘기려고 읽을 때            |  1.1초 |  **0.6초** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/118) |
| 답변 뒤에 남기는 저장 지점, 손대지 않은 저장소가 3개인 프로젝트 |  1.6초 |  **0.7초** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/90)  |
| 같은 일, Git 묶음 파일이 625개 쌓인 저장소                      |  4.5초 |  **2.6초** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/89)  |
| 파일이 35,816개인 저장소에서 바뀐 파일과 줄 수 읽기             |  1.3초 |  **0.7초** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/92)  |
| 이미 아는 저장소 8개를 다시 확인할 때 (Git 프로그램 24개 → 0개) | 607 ms | **2.8 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/107) |
| Rust: 사용량 화면에 쓸 Claude 기록 52MiB 읽기                   | 143 ms |  **25 ms** | [측정 결과](./crates/transcript-scan/RESULTS.md)          |
| Rust: 같은 일, Codex 기록                                       | 182 ms |  **31 ms** | [측정 결과](./crates/transcript-scan/RESULTS.md)          |
| Rust: 터미널 출력이 보일 때까지                                 | 399 ms |  **91 ms** | [측정 결과](./crates/provcore/RESULTS.md)                 |

Rust로 옮긴 부분은 무거운 답변을 처리할 때 메인 스레드의 CPU 사용도 64~79% 줄였습니다.

## v0.3 이후 달라진 점

| 버전                                                                                                                                    | 날짜          | 새로워진 것                                                                                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| [v0.20.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.20.0)                                                                   | 2027-01-02    | 사용량 한도와 실패를 스스로 넘기고, 멈추라면 언제나 멈추는 봇. 입력창의 답장 제안, 옆 화면과 이어진 오른쪽 패널.                                 |
| [v0.19.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.19.0)                                                                   | 2027-01-01    | 작업 순서표. 어떤 AI든 같은 순서로 일하고, 확인 없이 끝내면 한 번 되돌려 보냅니다. 긴 대화와 Git이 빨라졌습니다.                                 |
| [v0.18.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.18.0)                                                                   | 2026-12-30    | 하나로 이어진 사이드바와 본문, 접었다 펴는 세부 정보 카드, 자기 말투로 보고하는 봇, 지금까지 가장 큰 속도 개선.                                  |
| [v0.17.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.17.0)                                                                   | 2026-12-29    | 결과까지 보이는 체크리스트로 바뀐 작업 기록, 대화 옆 작업 목록, 링크마다 보낸 이유.                                                              |
| [v0.16.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.16.0)                                                                   | 2026-12-29    | 작업 기록, 작업 규칙, 작업 전 질문, 짧은 영상, 불필요한 코드를 줄이는 [Ponytail](https://github.com/DietrichGebert/ponytail) 규칙.               |
| [v0.15.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.15.0)                                                                   | 2026-12-27    | AI와 봇이 필요한 그림을 스스로 그립니다.                                                                                                         |
| [v0.14.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.14.0)                                                                   | 2026-12-27    | 계정 풀이 없어도 사용량 한도에서 다른 계정이 이어받습니다. 유리처럼 비치는 사이드바, PC가 얼마나 바쁜지 보이는 한 줄.                            |
| [v0.13.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.13.0)                                                                   | 2026-12-26    | 프로젝트 기억. 이전 작업의 결정과 실패가 새 대화로 이어집니다. 긴 대화의 메모리 사용이 줄었습니다.                                               |
| [v0.12.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.12.0)                                                                   | 2026-12-26    | 마스터가 팀 전체를 카드 한 장으로 제안하고, 봇은 `SOUL.md`로 전문가가 됩니다. 한 메시지를 여러 AI에 나눠 맡깁니다. 명령어는 `/stg`로 시작합니다. |
| [v0.11.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.11.0)                                                                   | 2026-12-24    | 모든 프로젝트를 이끄는 마스터 하나와 프로젝트별 캡틴. 프로젝트별 사이드바, 오른쪽 클릭 메뉴, 새 앱 아이콘.                                       |
| [v0.10.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.10.0)                                                                   | 2026-12-24    | 게시판과 그래프가 있는 실시간 스웜. 입력창의 **+** 메뉴.                                                                                         |
| [v0.7.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.7.0)~[v0.8.1](https://github.com/KimDaeHyun00/stego/releases/tag/v0.8.1) | 2026-12-23~24 | 새로 만든 봇 화면, 움직이는 상태 표시, 지평선 배경, 새 로딩 화면.                                                                                |
| [v0.4.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.4.0)~[v0.6.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.6.0) | 2026-12-20~22 | 서로 일을 맡기는 봇, 루틴, 모든 AI 계정을 모은 화면, 제공자별로 정리한 모델 선택기.                                                              |

모든 버전은 [릴리스 목록](https://github.com/KimDaeHyun00/stego/releases)에 있습니다.

## 계정 풀과 자동 전환 체인

이것이 없어도 사용량 한도에서 다른 계정이 이어받습니다. 순서를 직접 정하고 싶을 때 만드세요.

- **계정 풀.** 한 제공자의 여러 계정을 설정에서 클릭 한 번으로 묶습니다. 스레드는 쓰던 계정에 머물러 제공자의 프롬프트 캐시를 계속 쓰고, 그 계정이 다 찼을 때만 옮깁니다. 다음 계정을 고르는 방법은 `leastUsed`, `earliestReset`, `roundRobin`, `priority` 중에서 정합니다.
- **자동 전환 체인.** 풀과 계정을 잇는 순서입니다. 예를 들면 **Claude 풀 → Codex 풀 → Antigravity**입니다. 앞의 것이 다 찼을 때만 다음으로 가고, 되풀이는 건너뛰며, 바뀔 때마다 스레드에 표시됩니다.
- **함께 넘어가는 것.** 같은 제공자의 계정끼리는 하던 세션을 그대로 잇는 경우가 많습니다. 그렇지 않으면 다음 에이전트가 지금까지의 대화를 읽고, 그만큼 토큰을 씁니다.

Stego는 계정을 대신 만들거나, 제공자의 사용량 규칙을 우회하거나, 어떤 계정을 쓰는지 숨기지 않습니다.

## 구조

```mermaid
flowchart LR
  Web["웹 클라이언트"] --> Server["Node 컨트롤 플레인 서버"]
  Desktop["데스크톱 셸<br/>현재 Electron · 개발 중 Tauri v2"] --> Server
  Mobile["모바일 클라이언트"] --> Server
  Server --> Orchestrator["이벤트 소싱 오케스트레이터"]
  Server --> Bots["마스터, 캡틴, 봇<br/>실시간 스웜"]
  Bots --> Orchestrator
  Orchestrator --> Poold["stego-poold<br/>Rust 사이드카"]
  Poold --> Selection["사용량을 보고 계정 선택<br/>스레드 고정 + 쿨다운"]
  Poold --> Scanner["병렬 대화 기록 스캐너"]
  Orchestrator --> Chains["사용량 한도에서 이어받기<br/>계정 풀과 자동 전환 체인"]
  Orchestrator --> Claude["Claude Code"]
  Orchestrator --> Codex["Codex"]
  Orchestrator --> Others["Antigravity · Grok Build · OpenCode<br/>Kiro · Pi · Muse Code · fx · ACP 에이전트"]
```

제품의 중심은 TypeScript 서버입니다. 제공자 관리, 저장, 인증, 원격 접속, 클라이언트 동기화를 맡습니다. Rust는 맡은 일이 분명하고 효과를 잴 수 있는 곳에만 씁니다. `stego-poold`가 계정을 고르고 사용 기록을 읽습니다. `packages/contracts`가 통신 규격을 정해 두어서, 웹·데스크톱·모바일이 프로토콜을 나누지 않고 발전할 수 있습니다.

지금의 경계와 전환 계획은 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)를 참고하세요.

## 설치

### 다운로드

| 시스템        | [최신 릴리스](https://github.com/KimDaeHyun00/stego/releases/latest)의 파일   |
| ------------- | ----------------------------------------------------------------------------- |
| Windows x64   | `Stego-<버전>-x64.exe`                                                        |
| Linux x64     | `Stego-x86_64.AppImage`. Debian과 Ubuntu는 `Stego-<버전>-amd64.deb`도 됩니다. |
| 서버와 명령줄 | `stego-<버전>-win32-x64.zip`, `stego-<버전>-linux-x64.tar.gz`                 |

데스크톱 앱은 새 버전을 스스로 찾습니다. 에이전트가 하나 이상 있어야 하는데, 시작 페이지가 Claude Code, Codex, Antigravity를 설치하고 로그인까지 안내합니다.

서버에서 쓰거나 데스크톱 앱 없이 브라우저로 쓰려면 `stego` 명령을 한 줄로 설치하세요. Node도 컴파일러도 필요 없고, 새 버전은 `stego update`로 받습니다.

```sh
curl -fsSL https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts/install.sh | sh
# Windows PowerShell: irm https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts/install.ps1 | iex
```

Windows 설치 파일에는 아직 서명이 없어서 처음 열 때 Windows가 경고할 수 있습니다. 릴리스에 있는 `SHA256SUMS`로 파일이 맞는지 확인할 수 있습니다. macOS, ARM, 휴대폰용 설치 파일은 아직 없습니다. 이 기기들에서는 소스에서 빌드하세요.

### 소스에서 빌드

Git, [Vite+](https://viteplus.dev/guide/)(`vp`가 맞는 Node 버전을 가져옵니다), Rust stable이 필요합니다. Rust는 풀 데몬, 대화 기록 스캐너, 네이티브 도우미에 씁니다.

필요하면 Vite+를 설치하세요:

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

저장소를 받아 개발 빌드를 실행하세요:

```sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev
```

개발 서버가 출력하는 페어링 주소를 여세요. 처음 시작할 때 `stego-poold`도 함께 빌드합니다. 따로 빌드하려면 다음을 실행하세요:

```sh
vp run build:pool-core
```

개발 서버 대신 묶음 빌드로 로컬 서버를 쓰려면:

```sh
vp run build:desktop
node apps/server/dist/bin.mjs
```

배포판에서는 이 실행 파일을 `stego` 명령으로 씁니다. 내부 패키지는 `@stego-dev/*` 이름을 씁니다.

데이터는 보통 `~/.stego`에 두고, 따로 떼어 쓰려면 `STEGO_HOME`을 지정하세요. 실험에는 다른 폴더를 쓰고, 개발 서버를 실제로 쓰는 데이터 폴더에 연결하지 마세요.

## 문서

- [사용 안내서](./docs/user/README.md): 스레드, 봇, 제공자, 원격 접속, 설정
- [구조](./docs/ARCHITECTURE.md): 컨트롤 플레인, 풀 데몬, 자동 전환, 데스크톱의 경계
- [개발 안내](./docs/operations/00_development.md): 설정, 포트, 검사, 개발 서버, 로컬 빌드
- [대화 기록 스캐너 측정 결과](./crates/transcript-scan/RESULTS.md): 시험 자료, 측정 방법, 값, 한계
- [Tauri 데스크톱 셸](./apps/desktop-tauri/README.md): 개발 중인 셸이 지금 되는 것과 안 되는 것
- [브랜드 안내](./docs/BRAND.md): Stego 로고, 색, 사용 규칙

## 커뮤니티와 기여

- **버그 신고:** [버그 신고 양식](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml)에 다시 일어나게 하는 가장 짧은 방법과, 개인 정보를 지운 기록을 적어 주세요.
- **기능 제안:** 큰 PR을 열기 전에 [기능 제안](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml)을 먼저 올려 주세요.
- **보안:** [보안 정책](./.github/SECURITY.md)을 따르고, 관리자가 대응할 시간을 갖기 전에는 취약점을 공개하지 말아 주세요.
- **PR:** PR 하나에 문제 하나만 담고, 확인한 결과를 적고, 내기 전에 `vp run check:changed`를 실행하세요. 먼저 [개발 안내](./docs/operations/00_development.md)를 읽어 주세요.

지금 가장 도움이 되는 기여는 다시 일으킬 수 있는 버그 신고, 직접 잰 성능 자료, 문서 고치기, 범위가 분명한 수정입니다.

## 라이선스와 출처

Stego의 소스 코드는 [MIT License](./LICENSE)로 제공됩니다. 원본 T3 Code의 저작권과 라이선스 표시는 [LICENSE](./LICENSE)와 [NOTICE.md](./NOTICE.md)에 그대로 있습니다. Stego는 비공식 프로젝트이고 자체 이름과 픽셀 아트 브랜드를 씁니다. 원본 상표와의 경계는 [TRADEMARK.md](./TRADEMARK.md)를 참고하세요.
