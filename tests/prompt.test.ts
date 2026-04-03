import { describe, it, expect } from "vitest";
import { extractPromptText } from "../src/prompt.js";

describe("extractPromptText", () => {
  it("returns plain string as-is", () => {
    expect(extractPromptText("hello world")).toBe("hello world");
  });

  it("returns empty string for non-array, non-string input", () => {
    expect(extractPromptText(null)).toBe("");
    expect(extractPromptText(undefined)).toBe("");
    expect(extractPromptText(42)).toBe("");
    expect(extractPromptText({})).toBe("");
  });

  it("returns empty string for empty array", () => {
    expect(extractPromptText([])).toBe("");
  });

  it("returns joined text for text-only array", () => {
    const prompt = [
      { type: "text", text: "Fix the bug" },
      { type: "text", text: "in authentication" },
    ];
    expect(extractPromptText(prompt)).toBe("Fix the bug\nin authentication");
  });

  it("returns single text block without XML wrapping", () => {
    const prompt = [{ type: "text", text: "just a message" }];
    expect(extractPromptText(prompt)).toBe("just a message");
  });

  it("wraps in XML when mentions are present", () => {
    const prompt = [
      { type: "text", text: "Look at this file" },
      { type: "mention", name: "main.rs", uri: "file:///src/main.rs", text: "fn main() {}" },
    ];
    const result = extractPromptText(prompt);
    expect(result).toContain("<user_message>");
    expect(result).toContain("Look at this file");
    expect(result).toContain("<attached_context>");
    expect(result).toContain("[main.rs]");
    expect(result).toContain("fn main() {}");
  });

  it("wraps in XML when file_context blocks are present", () => {
    const prompt = [
      { type: "text", text: "user question" },
      { type: "file_context", name: "lib.rs", uri: "file:///src/lib.rs", content: "pub fn foo() {}" },
    ];
    const result = extractPromptText(prompt);
    expect(result).toContain("<attached_context>");
    expect(result).toContain("pub fn foo() {}");
  });

  it("handles resource blocks with URI only (no content)", () => {
    const prompt = [
      { type: "text", text: "check this" },
      { type: "resource", uri: "file:///nonexistent.rs" },
    ];
    const result = extractPromptText(prompt);
    expect(result).toContain("<attached_context>");
    expect(result).toContain("file:///nonexistent.rs");
  });

  it("skips unknown block types", () => {
    const prompt = [
      { type: "text", text: "hello" },
      { type: "unknown_type", data: "ignored" },
    ];
    expect(extractPromptText(prompt)).toBe("hello");
  });
});
