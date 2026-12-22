import { describe, expect, it } from "vite-plus/test";
import { providerInstanceInitials } from "./providerInstanceDisplay.ts";

describe("providerInstanceInitials", () => {
  it("preserves existing punctuation, apostrophe, and camel-case rules", () => {
    expect(providerInstanceInitials("Codex (hub)")).toBe("CH");
    expect(providerInstanceInitials("Theo's Codex")).toBe("TC");
    expect(providerInstanceInitials("Codex 'hub'")).toBe("CH");
    expect(providerInstanceInitials("ClaudeProx")).toBe("CP");
    expect(providerInstanceInitials("ClaudeProx Work")).toBe("CW");
    expect(providerInstanceInitials("Codex")).toBe("CO");
    expect(providerInstanceInitials("A")).toBe("A");
    expect(providerInstanceInitials("")).toBe("");
    expect(providerInstanceInitials("   ---  ")).toBe("");
  });

  it("distinguishes numbered Korean and English account labels instead of colliding", () => {
    expect(providerInstanceInitials("Antigravity 계정 1")).toBe("A1");
    expect(providerInstanceInitials("Antigravity 계정 2")).toBe("A2");
    expect(providerInstanceInitials("Antigravity 계정 5")).toBe("A5");
    expect(providerInstanceInitials("Antigravity 계정 10")).toBe("A10");
    expect(providerInstanceInitials("Antigravity 계정1")).toBe("A1");
    expect(providerInstanceInitials("Antigravity 계정2")).toBe("A2");
    expect(providerInstanceInitials("Antigravity 계정 1번")).toBe("A1");
    expect(providerInstanceInitials("Antigravity 계정 2호")).toBe("A2");
    expect(providerInstanceInitials("Claude 3")).toBe("C3");
    expect(providerInstanceInitials("Codex #2")).toBe("C2");
    expect(providerInstanceInitials("Codex (4)")).toBe("C4");
    expect(providerInstanceInitials("Antigravity1")).toBe("A1");
    expect(providerInstanceInitials("클로드 계정 1")).toBe("클1");
    expect(providerInstanceInitials("클로드 계정 2")).toBe("클2");
    expect(providerInstanceInitials("계정3")).toBe("계3");
  });

  it("keeps non-index numbers and single-word numeric labels sensible", () => {
    expect(providerInstanceInitials("Codex 2026")).toBe("C2");
    expect(providerInstanceInitials("Codex2026")).toBe("CO");
    expect(providerInstanceInitials("123")).toBe("12");
    expect(providerInstanceInitials("구글 클라우드")).toBe("구클");
    expect(providerInstanceInitials("Cafe\u0301 E\u0301clair")).toBe("CÉ");
  });
});
