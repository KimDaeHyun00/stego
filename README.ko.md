<p align="center">
  <img src="./assets/brand/bots-banner.webp" alt="별이 빛나는 밤하늘 아래 Stego와 펠트 봇 여섯 마리" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | 한국어 | <a href="./README.ja.md">日本語</a> | <a href="./README.zh.md">中文</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <a href="https://github.com/KimDaeHyun00/stego/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/KimDaeHyun00/stego?color=346bf1" /></a>
  <img alt="Core: Rust + TypeScript" src="https://img.shields.io/badge/core-Rust%20%2B%20TypeScript-4f7cff.svg" />
</p>

# Stego

**Stego는 Claude Code, Codex, Gemini CLI를 한곳에서 쓰는 로컬 작업 공간입니다.** Code에서 직접 코딩하거나 봇에게 작업을 맡길 수 있습니다. 계정 풀을 설정하면 한도에 도달해도 사용 가능한 다른 계정으로 대화를 이어갑니다.

## 봇 작업공간

"필터를 닫으면 왜 검색창에서 커서가 사라질까?" 봇에게 물어본 뒤 그 질문을 작업으로 보내세요. 실행 전에 계획을 수정하고, 모바일 화면 확인도 대기열에 넣을 수 있습니다.

_실제 Stego 화면이며 대화와 테스트 결과는 예시입니다. [Stego v0.3.0 릴리스 노트](https://github.com/KimDaeHyun00/stego/releases/tag/v0.3.0)_

![검색창 포커스를 복구하는 세 단계 계획과 승인 버튼](./apps/marketing/public/bots/ko/plan.webp)

**펠트 캐릭터 21종** 중에서 봇의 얼굴을 골라 보세요. 봇마다 대화와 작업 대기열이 따로 있습니다. 끝난 작업을 펼치면 변경 내용과 검증 결과를 다시 볼 수 있습니다.

<a href="./apps/marketing/public/bots/ko/characters.webp"><img src="./apps/marketing/public/bots/ko/characters.webp" width="49%" alt="걷는 공룡 미리보기와 21종의 캐릭터 선택 화면" /></a> <a href="./apps/marketing/public/bots/ko/results.webp"><img src="./apps/marketing/public/bots/ko/results.webp" width="49%" alt="네모가 보고한 키보드와 모바일 테스트 결과" /></a>

[봇 모드 둘러보기](https://kimdaehyun00.github.io/stego/ko/#bots) · [대화](./apps/marketing/public/bots/ko/chat.webp) · [작업 대기열](./apps/marketing/public/bots/ko/queue.webp) · [작업 기록](./apps/marketing/public/bots/ko/history.webp)

Stego는 MIT 라이선스의 T3 Code 코드베이스에서 출발한, 커뮤니티가 유지하는 독립 포크입니다. 쿼터 인식 오케스트레이션, Rust 네이티브 핫패스, 빠른 멀티서피스 컨트롤 플레인에 집중합니다.

> Stego는 비공식 포크이며 T3 Tools, Inc.와 제휴하거나 그 승인을 받지 않았습니다. [NOTICE.md](./NOTICE.md)와 [TRADEMARK.md](./TRADEMARK.md)를 참고하세요.

## Stego의 차별점

### 단순 순환이 아니라 페일오버하는 멀티계정 풀

- **원클릭 풀 생성.** 설정에서 같은 제공자 드라이버의 계정이 두 개 이상 발견되면 그 계정들로 풀을 한 번에 만들 수 있습니다. 풀은 하나의 드라이버에 속한 여러 계정을 묶으며, Claude Code, Codex, ACP를 통한 Gemini CLI 및 기타 구성된 제공자 인스턴스 형태를 지원합니다.
- **스레드 고정 친화성.** 계정이 사용 가능한 동안에는 활성 스레드를 같은 계정에 유지해, 메시지마다 무작위로 순환하는 대신 제공자 측 프롬프트 캐시 지역성을 보존합니다.
- **쿼터 인식 자동 페일오버.** 사용량 윈도우, 쿼터 쿨다운, 레이트 리밋 쿨다운, 오류 백오프, 계정 우선순위가 결정론적 선택 정책(`leastUsed`, `earliestReset`, `roundRobin`, `priority`)에 반영됩니다. 활성 계정이 쿼터 벽에 부딪히면 풀이 다른 구성원을 자동으로 선택할 수 있습니다.
- **이동 후에도 컨텍스트 유지.** 호환되는 같은 드라이버 이동은 재시작 후 재개할 수 있고, 그렇지 않으면 Stego가 보이는 스레드 히스토리에서 전체 컨텍스트 핸드오프를 만듭니다. 제공자를 넘나드는 이동은 항상 이 핸드오프 형태를 사용하며 토큰을 소비할 수 있습니다.

### 크로스 제공자 페일오버 체인

- 풀이나 개별 제공자 계정을 순서대로 연결할 수 있습니다. 예를 들면 **Claude 풀 → Codex 풀 → Gemini를 지원하는 ACP 계정**입니다.
- 스레드는 첫 번째 홉에서 시작하면 체인에 옵트인합니다. 이후 홉은 현재 경로가 소진된 뒤에만 시도합니다.
- 체인 커서는 앞으로만 이동하고, 반복되는 대상과 루프는 건너뜁니다. 페일오버는 조용한 제공자 교체가 아니라 스레드 타임라인에 명시적으로 표시됩니다.

### 측정값이 있는 Rust 네이티브 코어

`stego-poold`는 결정론적 풀 선택, 쿨다운 및 친화성 상태, 고성능 트랜스크립트 스캐닝을 담당하는 Rust 사이드카 데몬입니다. Node 컨트롤 플레인이 내구 상태를 소유하고 데몬 상태를 복원하며, Rust가 핫패스를 처리합니다.

M1 scan-cache 푸시다운이 적용된 사용량/트랜스크립트 스캔 경로를 엔드투엔드로 측정했습니다(제공자 형태의 합성 코퍼스 각각 약 52 MiB, 워밍업 후 3회 측정의 중앙값, i7-13700 기반 Windows 머신):

- **Claude 사용량 스캔:** TypeScript 기준선 142.8 ms → scan-cache 경로 25.1 ms, 엔드투엔드 기준 **5.68배 빠름**.
- **Codex 사용량 스캔:** TypeScript 기준선 182.0 ms → scan-cache 경로 31.3 ms, 엔드투엔드 기준 **5.82배 빠름**.
- compact scan-cache row를 사용해 와이어 페이로드가 이전 full-object 데몬 응답보다 **82–90% 감소**했으며, 결과는 TypeScript 결과와 바이트 단위로 정확히 일치합니다.
- 스캔 엔진만 따로 측정한 마이크로벤치마크에서는 Claude 병렬 스캔이 최대 **11.31배**, Codex가 **11.11배** 빨랐고, 최대 RSS는 Claude에서 **7.16배**, Codex에서 **8.21배** 더 낮았습니다. 이는 위의 엔드투엔드 측정보다 범위가 좁은 보조 수치입니다.

이 수치는 한 머신에서 합성 제공자 코퍼스로 측정한 값이며 플랫폼 전반의 보증이 아닙니다. 방법론, 원본 데이터, 주의 사항은 [crates/transcript-scan/RESULTS.md](./crates/transcript-scan/RESULTS.md)에 있습니다.

### 멀티서피스 및 원격 지원

- 클라이언트가 공유하는 타입 안전 계약을 기반으로 한 로컬 우선 WebSocket 컨트롤 플레인
- 웹 클라이언트, 업스트림에서 계승한 Electron 데스크톱 호환 레이어, React Native/Nitro 모바일 클라이언트
- 다른 기기에서 워크스테이션을 제어할 수 있는 원격 지원 아키텍처
- `apps/desktop-tauri`에는 진행 중임을 명확히 표시한 경량 Tauri v2 셸 기반이 있으며, 프로덕션 요구사항도 문서화되어 있습니다

### 명확한 경계

Stego는 예비 제공자 계정을 만들거나 제공자의 쿼터 규칙을 우회하거나 계정 선택을 숨기지 않습니다. 풀 구성원은 사용자가 사용할 권한이 있는 제공자 인스턴스에 대한 명시적 사용자 설정입니다.

## 아키텍처

```mermaid
flowchart LR
  Web["웹 클라이언트"] --> Server["Node 컨트롤 플레인 서버"]
  Desktop["데스크톱 셸<br/>현재 Electron · 개발 중 Tauri v2"] --> Server
  Mobile["모바일 클라이언트"] --> Server
  Server --> Orchestrator["이벤트 소스드 오케스트레이터"]
  Orchestrator --> Poold["stego-poold<br/>Rust 사이드카"]
  Poold --> Selection["쿼터 인식 선택<br/>스레드 고정 + 쿨다운"]
  Poold --> Scanner["병렬 트랜스크립트 스캐너"]
  Orchestrator --> Chains["순서 있는 페일오버 체인<br/>전체 컨텍스트 핸드오프"]
  Orchestrator --> Claude["Claude Code 인스턴스"]
  Orchestrator --> Codex["Codex 인스턴스"]
  Orchestrator --> Acp["ACP 에이전트<br/>Gemini CLI 포함"]
```

TypeScript 서버는 제품 컨트롤 플레인으로 남아 프로바이더 감독, 영속성, 인증, 원격 접속, 클라이언트 동기화를 담당합니다. Rust는 소유권이 좁고 측정 가능한 지점에 도입됩니다. `packages/contracts`는 와이어 경계로 유지되어 웹, 데스크톱, 모바일, 미래 셸 구현이 프로토콜을 포크하지 않고 발전할 수 있습니다.

현재 아키텍처 경계와 전환 계획은 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)를 참고하세요.

## 설치 및 다운로드

### 설치 파일

[GitHub Releases](https://github.com/KimDaeHyun00/stego/releases)에서 운영체제에 맞는 설치 파일을 받으세요. 제삼자가 다시 포장한 설치 파일은 사용하지 마세요.

### 소스에서 빌드

필수 조건:

- Git
- [Vite+](https://viteplus.dev/guide/)(`vp`가 저장소에 고정된 Node 버전을 설치하고 사용)
- Rust stable — 풀 데몬, 트랜스크립트 스캐너, 네이티브 도우미에 필요

필요하면 Vite+를 설치하세요:

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

개발 빌드를 클론하고 실행하세요:

```sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev
```

개발 러너가 출력하는 페어링 URL을 여세요. 첫 개발 시작도 `stego-poold` 빌드를 시도합니다. 명시적으로 빌드하려면 다음을 실행하세요:

```sh
vp run build:pool-core
```

개발 서버가 아니라 번들된 로컬 서버 빌드를 원하면:

```sh
vp run build:desktop
node apps/server/dist/bin.mjs
```

패키징된 빌드는 이 엔트리포인트를 `stego` 명령으로 노출하며, 위의 직접 `node` 호출은 소스 트리에서의 동등한 실행 방법입니다. 내부 워크스페이스 패키지는 `@stego-dev/*` 범위를 사용합니다.

런타임 상태는 기본적으로 `~/.stego` 아래에 두며, 명시적 격리를 위해 `STEGO_HOME`을 사용할 수 있습니다. 실험에는 별도 홈을 사용하고, 개발 서버를 실사용 중인 프로덕션 상태 디렉터리에 연결하지 마세요.

## 문서

- [아키텍처](./docs/ARCHITECTURE.md) — 현재 컨트롤 플레인, 풀 데몬, 페일오버, 데스크톱 경계
- [개발 런북](./docs/operations/00_development.md) — 설정, 포트, 검사, 개발 서버, 로컬 아티팩트 빌드
- [트랜스크립트 스캐너 결과](./crates/transcript-scan/RESULTS.md) — 컨포먼스 코퍼스, 벤치마크 방법, 측정값, 주의 사항
- [Tauri 데스크톱 셸](./apps/desktop-tauri/README.md) — 개발 기반의 현재 상태와 프로덕션 교체 기준
- [사용자 가이드 색인](./docs/user/README.md) — 스레드, 제공자, 원격 접속, 설정, 워크플로 안내
- [브랜드 키트](./docs/BRAND.md) — Stego 마크, 색상, 사용 규칙

## 커뮤니티 및 기여

- **버그 보고:** 최소 재현과 민감한 정보를 제거한 로그를 포함해 [버그 보고 양식](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml)을 사용하세요.
- **기능 제안:** 큰 PR을 열기 전에 먼저 [기능 제안](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml)을 등록하세요.
- **보안:** [보안 정책](./.github/SECURITY.md)을 따르고, 유지관리자가 대응할 합리적인 시간을 갖기 전까지 취약점을 공개하지 마세요.
- **풀 리퀘스트:** PR 하나당 문제 하나만 다루고, 검증 증거를 포함하며, 제출 전에 `vp run check:changed`를 실행하세요. 먼저 [개발 런북](./docs/operations/00_development.md)을 읽어주세요.

지금 가장 가치 있는 기여는 재현 가능한 버그 보고, 측정된 성능 데이터, 문서 수정, 아키텍처 경계를 존중하는 범위가 명확한 수정입니다.

## 라이선스 및 출처 표기

Stego의 소스 코드는 [MIT License](./LICENSE)로 제공됩니다. 원래 T3 Code의 저작권과 라이선스 표기는 [LICENSE](./LICENSE)와 [NOTICE.md](./NOTICE.md)에 유지됩니다. Stego는 비공식 프로젝트이며 자체 이름과 픽셀 아트 브랜드를 사용합니다. 업스트림 상표 경계는 [TRADEMARK.md](./TRADEMARK.md)를 참고하세요.
