import { describe, it, expect } from "vitest";
import { buildConversationPrompt } from "../src/session.js";
import type { Message } from "../src/session.js";

describe("buildConversationPrompt", () => {
  it("returns bare text for single message (first turn)", () => {
    const history: Message[] = [{ role: "user", content: "fix the tests" }];
    expect(buildConversationPrompt(history)).toBe("fix the tests");
  });

  it("returns empty string for empty history", () => {
    expect(buildConversationPrompt([])).toBe("");
  });

  it("wraps multiple messages in XML tags", () => {
    const history: Message[] = [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi there" },
      { role: "user", content: "fix the bug" },
    ];
    const result = buildConversationPrompt(history);
    expect(result).toContain("<conversation_history>");
    expect(result).toContain("</conversation_history>");
    expect(result).toContain("[user]: hello");
    expect(result).toContain("[assistant]: hi there");
    expect(result).toContain("[user]: fix the bug");
    expect(result).toContain("Please continue the conversation above.");
  });

  it("does not truncate short history", () => {
    const history: Message[] = [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
    ];
    const result = buildConversationPrompt(history);
    expect(result).not.toContain("truncated");
    expect(result).toContain("[user]: a");
    expect(result).toContain("[assistant]: b");
  });

  it("truncates very long history but keeps at least last 2 turns", () => {
    const history: Message[] = [];
    // Create history that exceeds 40k chars
    for (let i = 0; i < 100; i++) {
      history.push({ role: "user", content: "x".repeat(300) });
      history.push({ role: "assistant", content: "y".repeat(300) });
    }
    // Add last two clearly identifiable turns
    history.push({ role: "user", content: "final user message" });
    history.push({ role: "assistant", content: "final assistant message" });

    const result = buildConversationPrompt(history);
    expect(result).toContain("final user message");
    expect(result).toContain("final assistant message");
    expect(result).toContain("truncated");
  });

  it("includes truncation note when history is trimmed", () => {
    const longContent = "a".repeat(500);
    const history: Message[] = Array.from({ length: 100 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: longContent,
    }));
    const result = buildConversationPrompt(history);
    expect(result).toContain("[Note: older conversation history has been truncated");
  });
});
