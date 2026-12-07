<p align="center">
  <img src="./assets/brand/banner-github.svg" alt="Stego" width="100%" />
</p>

<p align="center">
  <a href="./README.md">English</a> | 한국어 | <a href="./README.ja.md">日本語</a> | <a href="./README.zh.md">中文</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <img alt="Multi-account pools" src="https://img.shields.io/badge/multi--account-pools-22e58a.svg" />
  <img alt="Rust + Tauri v2 roadmap" src="https://img.shields.io/badge/rust%20%2B%20tauri%20v2-roadmap-4f7cff.svg" />
</p>

# Stego

Stego는 Claude Code, Codex, Gemini 같은 코딩 에이전트를 여러 계정으로 운영하는 사람들을 위한 오픈소스 Rust 가속 컨트롤 플레인입니다. 사용량 한도, 계정 전환 비용, 흩어진 워크스테이션 상태를 하나의 빠른 로컬 인터페이스로 모으는 것을 목표로 합니다.

Stego는 MIT 라이선스로 공개된 T3 Code 코드베이스에서 출발하지만, 독립적인 커뮤니티 포크로서 쿼터 인식 멀티계정 풀과 픽셀 디더링 옵시디언 UI에 집중합니다.

> Stego는 비공식 포크이며 T3 Tools, Inc.와 제휴하거나 그 승인을 받지 않았습니다. [NOTICE.md](./NOTICE.md)와 [TRADEMARK.md](./TRADEMARK.md)를 참고하세요.

## 왜 Stego인가?

- **여러 계정, 하나의 조종석.** 공식 CLI 프로필을 격리한 채 Claude Code, Codex, Gemini 작업을 자동 전환하고 모든 스레드를 추적할 수 있습니다.
- **쿼터 인식 설계.** 단순 라운드로빈이 아니라 사용량 윈도우, 쿨다운, 계정 상태, 제공자별 제약을 중심으로 풀을 설계합니다.
- **로컬 우선, 원격 지원.** 워크스테이션에서 컨트롤 플레인을 실행하고 다른 기기에서 접속할 수 있습니다. 자격 증명은 공식 CLI의 홈에 둡니다.
- **Rust 고속 경로.** 2단계에서 풀 선택, 프로세스 감독, 핫패스 상태를 Cargo 워크스페이스로 옮기고 Tauri v2 데스크톱 셸을 준비합니다.
- **명확한 인터페이스.** 어두운 옵시디언 표면, 코발트 액센트, 픽셀 아트, 한국어·영어·일본어·중국어 현지화를 지향합니다.

## 주요 기능

- T3 Code의 검증된 WebSocket 아키텍처에서 계승한 멀티스레드 에이전트 제어
- 현재는 웹 클라이언트 중심, 포크 재구성 동안 데스크톱·모바일 호환성 유지
- Claude Code, Codex, Gemini용 계정 풀 모델(2단계)
- 자격 증명 수집이 아닌 공식 CLI 프로필 격리
- 픽셀 디더링 Stego 브랜드와 홈/새 스레드 히어로 아트워크
- MIT 라이선스와 투명한 포크 저작권 표기

## 아키텍처

```mermaid
flowchart LR
  Web[웹 클라이언트] --> Server[Node 컨트롤 플레인 서버]
  Desktop[Tauri v2 데스크톱 셸<br/>2단계] --> Server
  Server --> Rust[Rust crates<br/>2단계]
  Rust --> Pool[pool-core<br/>쿼터 + 계정 선택]
  Server --> Claude[Claude Code CLI 프로필]
  Server --> Codex[Codex CLI 프로필]
  Server --> Gemini[Gemini CLI 프로필]
```

## 저장소 구조

```text
apps/
  web/          React 컨트롤 플레인 UI
  server/       WebSocket 서버와 제공자 오케스트레이션
  desktop/      현재 Electron 셸(호환성 유지)
  mobile/       React Native 클라이언트(호환성 유지)
crates/         Rust Cargo 워크스페이스 계획(2단계)
packages/       공유 계약, 런타임, 제공자, 통합 패키지
assets/brand/   Stego SVG 브랜드 키트
docs/           아키텍처, 브랜드, 운영, 내부 문서
```

## 개발 빠른 시작

```powershell
git clone -c core.longpaths=true <your-stego-remote> stego
cd stego
vp i
vp run dev --home-dir "C:/path/to/.stego-dev-home"
```

유용한 검사:

```powershell
vp run i18n:check
vp run check:changed
vp run typecheck
```

## 로드맵

### 1단계 — 독립 기반

- Stego 브랜드 시스템, 다국어 README, 고지 문서, 저장소 문서
- 홈 및 새 스레드 히어로의 옵시디언/코발트 UI
- MIT 저작권 표기를 유지하면서 T3 Code 상표와 분리

### 2단계 — Rust 계정 풀

- 계정 상태, 쿼터 윈도우, 쿨다운, 선택 정책을 담당하는 `crates/pool-core`
- Claude Code, Codex, Gemini 공식 CLI 프로필 격리
- `apps/desktop-tauri`의 초기 Tauri v2 셸

### 3단계 — 제품 완성도

- 오케스트레이터와 UI의 풀 인식 라우팅
- 전체 인터페이스 현지화
- 마이그레이션 도구, 릴리스 패키징, 호환성 테스트

## 라이선스 및 출처 표기

Stego는 MIT 라이선스입니다. 원래 T3 Code의 저작권과 라이선스 표기는 [LICENSE](./LICENSE)와 [NOTICE.md](./NOTICE.md)에 유지됩니다. T3 Code 상표, 로고, 브랜딩은 Stego 브랜딩으로 사용하지 않습니다.
