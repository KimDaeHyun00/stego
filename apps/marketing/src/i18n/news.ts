import type { Locale } from "./locales";

interface NewsEntry {
  /** First version of a range that shares one entry. */
  readonly from?: string;
  readonly version: string;
  readonly date: string;
  readonly text: Record<Locale, string>;
}

// Newest first. A new release adds one entry here and one row to each README table.
export const NEWS: ReadonlyArray<NewsEntry> = [
  {
    version: "v0.20.0",
    date: "2027-01-02",
    text: {
      en: "Bots that get past limits and failures by themselves, and always stop when told. Suggested replies in the message box, and a right panel joined to the page.",
      ko: "사용량 한도와 실패를 스스로 넘기고, 멈추라면 언제나 멈추는 봇. 입력창의 답장 제안, 옆 화면과 이어진 오른쪽 패널.",
      ja: "上限や失敗を自分で乗り越え、止めればいつでも止まるボット。入力欄の返信の提案、画面とひと続きの右パネル。",
      zh: "能自己越过用量上限和失败、说停就停的机器人。输入框里的回复建议，与页面连成一体的右侧面板。",
    },
  },
  {
    version: "v0.19.0",
    date: "2027-01-01",
    text: {
      en: "The playbook: every AI works in the same order, and goes back once when nothing was checked. Long conversations and Git got faster.",
      ko: "작업 순서표. 어떤 AI든 같은 순서로 일하고, 확인 없이 끝내면 한 번 되돌려 보냅니다. 긴 대화와 Git이 빨라졌습니다.",
      ja: "作業手順。どのAIも同じ順番で働き、確認せずに終えると一度だけ差し戻されます。長い会話とGitが速くなりました。",
      zh: "工作规程：每个 AI 都按同样的顺序工作，没有验证就结束会被退回一次。长对话和 Git 变快了。",
    },
  },
  {
    version: "v0.18.0",
    date: "2026-12-30",
    text: {
      en: "Sidebar and content joined into one surface, a details card that folds away, bots that report in their own voice, and the biggest round of speed-ups so far.",
      ko: "하나로 이어진 사이드바와 본문, 접었다 펴는 세부 정보 카드, 자기 말투로 보고하는 봇, 지금까지 가장 큰 속도 개선.",
      ja: "ひと続きになったサイドバーと本文、折りたためる詳細カード、自分の口調で報告するボット、これまでで最大の高速化。",
      zh: "侧边栏与正文连成一体，详情卡片可以收起，机器人用自己的口吻汇报，以及迄今最大的一次提速。",
    },
  },
  {
    version: "v0.17.0",
    date: "2026-12-29",
    text: {
      en: "The work record as a checklist with outcomes, the task list beside the chat, and the reason you shared each link.",
      ko: "결과까지 보이는 체크리스트로 바뀐 작업 기록, 대화 옆 작업 목록, 링크마다 보낸 이유.",
      ja: "結果まで見えるチェックリストになった作業記録、会話の横のタスクリスト、リンクごとの送った理由。",
      zh: "工作记录变成能看到结果的清单，任务列表显示在对话旁边，每个链接都写明发送的原因。",
    },
  },
  {
    version: "v0.16.0",
    date: "2026-12-29",
    text: {
      en: "Work record, work rules, questions before work, short videos, and the Ponytail rules for less code.",
      ko: "작업 기록, 작업 규칙, 작업 전 질문, 짧은 영상, 불필요한 코드를 줄이는 Ponytail 규칙.",
      ja: "作業記録、作業ルール、作業前の質問、短い動画、むだなコードを減らすPonytailルール。",
      zh: "工作记录、工作规则、开工前提问、短视频，以及减少多余代码的 Ponytail 规则。",
    },
  },
  {
    version: "v0.15.0",
    date: "2026-12-27",
    text: {
      en: "Agents and bots draw the pictures they need.",
      ko: "AI와 봇이 필요한 그림을 스스로 그립니다.",
      ja: "AIとボットが必要な画像を自分で描きます。",
      zh: "AI 和机器人自己画需要的图片。",
    },
  },
  {
    version: "v0.14.0",
    date: "2026-12-27",
    text: {
      en: "Work goes on with another account at a usage limit, without a pool. Frosted sidebar, and a line that shows how busy the PC is.",
      ko: "계정 풀이 없어도 사용량 한도에서 다른 계정이 이어받습니다. 유리처럼 비치는 사이드바, PC가 얼마나 바쁜지 보이는 한 줄.",
      ja: "プールがなくても、使用量の上限で別のアカウントが引き継ぎます。すりガラスのようなサイドバー、パソコンの忙しさがわかる1行。",
      zh: "没有账户池，用量用完时也会由其他账户接着做。磨砂玻璃般的侧边栏，以及显示电脑忙碌程度的一行。",
    },
  },
  {
    version: "v0.13.0",
    date: "2026-12-26",
    text: {
      en: "Project memory: earlier decisions and failures carry over to new conversations. Long conversations use less memory.",
      ko: "프로젝트 기억. 이전 작업의 결정과 실패가 새 대화로 이어집니다. 긴 대화의 메모리 사용이 줄었습니다.",
      ja: "プロジェクトの記憶。以前の決定や失敗が新しい会話に引き継がれます。長い会話のメモリ使用が減りました。",
      zh: "项目记忆：以前的决定和失败会带入新的对话。长对话占用的内存减少了。",
    },
  },
  {
    version: "v0.12.0",
    date: "2026-12-26",
    text: {
      en: "The master proposes a whole team on one card. Bots become experts with a SOUL.md. One message can go to several AIs. Commands start with /stg.",
      ko: "마스터가 팀 전체를 카드 한 장으로 제안하고, 봇은 SOUL.md로 전문가가 됩니다. 한 메시지를 여러 AI에 나눠 맡깁니다. 명령어는 /stg로 시작합니다.",
      ja: "マスターがチーム全体を1枚のカードで提案し、ボットはSOUL.mdで専門家になります。1つのメッセージを複数のAIに分けて頼めます。コマンドは/stgで始まります。",
      zh: "主控用一张卡片提出整支团队，机器人通过 SOUL.md 成为专家。一条消息可以分给多个 AI。命令以 /stg 开头。",
    },
  },
  {
    version: "v0.11.0",
    date: "2026-12-24",
    text: {
      en: "One master for every project, with a captain in each. Sidebar sorted by project, right-click menus, a new app icon.",
      ko: "모든 프로젝트를 이끄는 마스터 하나와 프로젝트별 캡틴. 프로젝트별 사이드바, 오른쪽 클릭 메뉴, 새 앱 아이콘.",
      ja: "すべてのプロジェクトを率いるマスターと、プロジェクトごとのキャプテン。プロジェクト別のサイドバー、右クリックメニュー、新しいアプリアイコン。",
      zh: "一个主控带领所有项目，每个项目有自己的队长。按项目排列的侧边栏、右键菜单、新的应用图标。",
    },
  },
  {
    version: "v0.10.0",
    date: "2026-12-24",
    text: {
      en: "Live swarms, with a board and a graph. The + menu in the message box.",
      ko: "게시판과 그래프가 있는 실시간 스웜. 입력창의 + 메뉴.",
      ja: "掲示板とグラフのあるライブスウォーム。入力欄の + メニュー。",
      zh: "带有消息板和关系图的实时集群。输入框的 + 菜单。",
    },
  },
  {
    from: "v0.7.0",
    version: "v0.8.1",
    date: "2026-12-24",
    text: {
      en: "Bot mode redesigned, moving status marks, the horizon background, and a new loading screen.",
      ko: "새로 만든 봇 화면, 움직이는 상태 표시, 지평선 배경, 새 로딩 화면.",
      ja: "作り直したボットの画面、動く状態表示、地平線の背景、新しい読み込み画面。",
      zh: "重新设计的机器人界面、会动的状态标记、地平线背景、新的加载画面。",
    },
  },
  {
    from: "v0.4.0",
    version: "v0.6.0",
    date: "2026-12-22",
    text: {
      en: "Bots that hand work to each other, routines, one page for all your AI accounts, and a model picker sorted by provider.",
      ko: "서로 일을 맡기는 봇, 루틴, 모든 AI 계정을 모은 화면, 제공자별로 정리한 모델 선택기.",
      ja: "互いに仕事を任せるボット、ルーチン、すべてのAIアカウントをまとめた画面、プロバイダー別のモデル選択。",
      zh: "能互相分派任务的机器人、例行任务、集中管理所有 AI 账户的页面、按提供方排列的模型选择器。",
    },
  },
];
