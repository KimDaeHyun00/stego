import { describe, expect, it } from "vite-plus/test";

import { stopWord } from "./stopWord.ts";

describe("stopWord", () => {
  it.each([
    "멈춰",
    "멈춰 지금!",
    "지금 당장 멈춰줘",
    "하던 거 멈춰",
    "그만",
    "그만 좀 해",
    "이제 그만해 주세요",
    "작업 중단하세요",
    "멈추세요.",
    "STOP!!",
    "Please stop.",
    "/stop",
    "停止！",
    "止めてください。",
    "¡Detente!",
    "Arrête !",
    "Хватит.",
  ])("takes %j for the work at hand", (text) => {
    expect(stopWord(text)).toBe("work");
  });

  it.each([
    "다 멈춰",
    "모두 중지!",
    "일 전부 그만해",
    "stop everything",
    "Stop all.",
    "全部停止",
    "Arrête tout !",
  ])("takes %j for all there is", (text) => {
    expect(stopWord(text)).toBe("all");
  });

  it.each([
    "",
    "QA 멈춰",
    "서버를 멈춰줘",
    "멈추지 마",
    "그만큼 좋아",
    "중지 버튼이 안 눌려요",
    "왜 멈췄어?",
    "stop the server",
    "don't stop",
    "para ti",
    "지금 바로 해줘",
  ])("leaves %j to the bot", (text) => {
    expect(stopWord(text)).toBeUndefined();
  });
});
