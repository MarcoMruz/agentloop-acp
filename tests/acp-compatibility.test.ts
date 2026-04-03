import { describe, it, expect, beforeEach, vi } from "vitest";
import { extractPromptText } from "../src/prompt.js";
import path from "node:path";
import fs from "node:fs";
import { createMockFileSystem, TEST_FILES } from "./helpers/fs-mock.js";

const testDir = "/mock/test/dir";

// Extended test files for ACP compatibility tests
const ACP_TEST_FILES = {
  ...TEST_FILES,
  // Additional test files for ACP compatibility tests
  'existing.js': { content: "// Existing file\nconsole.log('test');" },
  'large-existing.txt': { content: 'x'.repeat(150 * 1024) }, // Over size limit
  // Mock files for limit testing
  'md-0.txt': { content: 'Content 0' },
  'md-1.txt': { content: 'Content 1' },
  'md-2.txt': { content: 'Content 2' },
  'md-3.txt': { content: 'Content 3' },
  'md-4.txt': { content: 'Content 4' },
  'md-5.txt': { content: 'Content 5' },
  'md-6.txt': { content: 'Content 6' },
  'md-7.txt': { content: 'Content 7' }
};

describe("ACP Backward Compatibility", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    
    // Setup mock file system with ACP test files
    const mockFs = createMockFileSystem(ACP_TEST_FILES);
    (fs.existsSync as any).mockImplementation(mockFs.existsSync);
    (fs.readFileSync as any).mockImplementation(mockFs.readFileSync);
    (fs.statSync as any).mockImplementation(mockFs.statSync);
    (fs.accessSync as any).mockImplementation(mockFs.accessSync);
  });

  describe("Legacy ACP Block Types", () => {
    it("preserves text-only prompts without XML wrapping", () => {
      const prompt = [
        { type: "text", text: "Hello" },
        { type: "text", text: "World" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toBe("Hello\nWorld");
      expect(result).not.toContain("<user_message>");
      expect(result).not.toContain("<attached_context>");
    });

    it("handles file_context blocks correctly", () => {
      const prompt = [
        { type: "text", text: "Review this code" },
        { type: "file_context", name: "main.js", content: "console.log('hello');" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<user_message>");
      expect(result).toContain("Review this code");
      expect(result).toContain("<attached_context>");
      expect(result).toContain("[main.js]");
      expect(result).toContain("console.log('hello');");
    });

    it("handles mention blocks correctly", () => {
      const prompt = [
        { type: "text", text: "Look at this file" },
        { type: "mention", name: "auth.rs", uri: "file:///src/auth.rs", text: "fn authenticate() {}" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<user_message>");
      expect(result).toContain("Look at this file");
      expect(result).toContain("<attached_context>");
      expect(result).toContain("[auth.rs]");
      expect(result).toContain("fn authenticate() {}");
    });

    it("handles resource blocks with URI only", () => {
      const prompt = [
        { type: "text", text: "Check this" },
        { type: "resource", uri: "file:///docs/readme.md" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<user_message>");
      expect(result).toContain("<attached_context>");
      // URI-only resources should be included even if file doesn't exist
      expect(result).toContain("[file:///docs/readme.md]");
    });

    it("handles code_context blocks", () => {
      const prompt = [
        { type: "text", text: "Fix this" },
        { type: "code_context", language: "python", code: "def broken():\n    return None" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<user_message>");
      expect(result).toContain("<attached_context>");
      expect(result).toContain("def broken():");
    });

    it("handles resource_link blocks", () => {
      const prompt = [
        { type: "text", text: "Reference" },
        { type: "resource_link", uri: "https://example.com/api", title: "API Docs" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<user_message>");
      expect(result).toContain("<attached_context>");
      expect(result).toContain("[API Docs]");
      expect(result).toContain("https://example.com/api");
    });
  });

  describe("File URI Processing", () => {
    it("reads file:// URIs when possible", () => {
      const prompt = [
        { type: "text", text: "Check this file" },
        { type: "resource", uri: `file://${path.join(testDir, "existing.js")}` }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("[existing.js]");
      expect(result).toContain("// Existing file");
    });

    it("handles file:// URIs that exceed size limits", () => {
      const prompt = [
        { type: "text", text: "Large file check" },
        { type: "resource", uri: `file://${path.join(testDir, "large-existing.txt")}` }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<attached_context>");
      expect(result).toContain("Error: File too large");
    });

    it("handles file:// URIs for non-existent files", () => {
      const prompt = [
        { type: "text", text: "Missing file" },
        { type: "resource", uri: `file://${path.join(testDir, "nonexistent.js")}` }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<attached_context>");
      expect(result).toContain("Error: File not found");
    });

    it("handles file:// URIs with security violations", () => {
      const prompt = [
        { type: "text", text: "Security test" },
        { type: "resource", uri: `file://${path.join(testDir, "../../../etc/passwd")}` }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<attached_context>");
      expect(result).toContain("Security validation failed");
    });

    it("prefers inline content over file:// URIs", () => {
      const prompt = [
        { type: "text", text: "Inline content test" },
        { 
          type: "resource", 
          uri: `file://${path.join(testDir, "existing.js")}`,
          content: "// Inline content here"
        }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("// Inline content here");
      expect(result).not.toContain("// Existing file");
    });
  });

  describe("Mixed Content Scenarios", () => {
    it("combines ACP blocks with markdown file processing", () => {
      const prompt = [
        { type: "text", text: "Review files: [Config](data.json)" },
        { type: "file_context", name: "helper.js", content: "// Helper function" },
        { type: "text", text: "And check: [Script](small.js)" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("<user_message>");
      expect(result).toContain("<attached_context>");
      
      // Should include both markdown files and ACP blocks
      expect(result).toContain("[data.json]");
      expect(result).toContain("[small.js]");
      expect(result).toContain("[helper.js]");
      expect(result).toContain("// Helper function");
    });

    it("respects file count limits across all sources", () => {
      // Create ACP blocks
      const acpBlocks = Array.from({ length: 3 }, (_, i) => ({
        type: "file_context",
        name: `acp-${i + 1}.js`,
        content: `// ACP file ${i + 1}`
      }));
      
      // Create markdown with 8 file references (would exceed limit of 10 with ACP blocks)
      const mdLinks = Array.from({ length: 8 }, (_, i) => `[md-${i}.txt](md-${i}.txt)`).join(' ');
      
      const prompt = [
        { type: "text", text: `Files: ${mdLinks}` },
        ...acpBlocks
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      // Should contain limit exceeded message since we have 8 markdown + 3 ACP = 11 > 10
      expect(result).toContain("File limit exceeded: Maximum 10 files per prompt");
      
      // Should still contain ACP blocks (processed first)
      expect(result).toContain("[acp-1.js]");
    });

    it("handles unknown block types gracefully", () => {
      const prompt = [
        { type: "text", text: "Valid text" },
        { type: "unknown_type", data: "should be ignored" },
        { type: "file_context", name: "valid.js", content: "console.log('valid');" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("Valid text");
      expect(result).toContain("[valid.js]");
      expect(result).not.toContain("should be ignored");
    });

    it("preserves block order in context section", () => {
      const prompt = [
        { type: "text", text: "Order test" },
        { type: "file_context", name: "first.js", content: "// First" },
        { type: "mention", name: "second.rs", text: "// Second" },
        { type: "resource", uri: "file:///third.py", content: "# Third" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      const firstPos = result.indexOf("[first.js]");
      const secondPos = result.indexOf("[second.rs]");
      const thirdPos = result.indexOf("[third.py]");
      
      expect(firstPos).toBeGreaterThan(-1);
      expect(secondPos).toBeGreaterThan(-1);
      expect(thirdPos).toBeGreaterThan(-1);
      
      expect(firstPos).toBeLessThan(secondPos);
      expect(secondPos).toBeLessThan(thirdPos);
    });
  });

  describe("Empty and Edge Cases", () => {
    it("handles empty content in blocks", () => {
      const prompt = [
        { type: "text", text: "Empty content test" },
        { type: "file_context", name: "empty.js", content: "" },
        { type: "mention", name: "empty-mention.rs", text: "" },
        { type: "resource", uri: "file:///empty" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("<user_message>");
      expect(result).toContain("<attached_context>");
      
      // Empty content blocks should still create entries
      expect(result).toContain("[empty.js]");
      expect(result).toContain("[empty-mention.rs]");
      expect(result).toContain("file:///empty");
    });

    it("handles missing required fields gracefully", () => {
      const prompt = [
        { type: "text", text: "Valid text" },
        { type: "file_context", name: "missing-content.js" }, // Missing content
        { type: "mention" }, // Missing name and text
        { type: "resource" } // Missing URI
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("Valid text");
      // Invalid blocks should be skipped
      expect(result).not.toContain("[missing-content.js]");
    });

    it("maintains compatibility with minimal block structure", () => {
      const prompt = [
        { type: "text", text: "Minimal test" },
        { type: "file_context", name: "min.js", content: "x" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      expect(result).toContain("[min.js]");
      expect(result).toContain("x");
    });

    it("handles large number of blocks efficiently", () => {
      // Create many blocks to test performance
      const blocks = Array.from({ length: 20 }, (_, i) => ({
        type: "file_context",
        name: `file${i}.js`,
        content: `// File ${i}`
      }));
      
      const prompt = [
        { type: "text", text: "Performance test" },
        ...blocks
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      // Should respect file limits
      const blockCount = (result.match(/\[file\d+\.js\]/g) || []).length;
      expect(blockCount).toBeLessThanOrEqual(10);
    });
  });

  describe("Content Formatting", () => {
    it("preserves original content formatting", () => {
      const prompt = [
        { type: "text", text: "Formatting test" },
        { type: "file_context", name: "formatted.py", content: "def test():\n    if True:\n        print('hello')" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("def test():");
      expect(result).toContain("    if True:");
      expect(result).toContain("        print('hello')");
    });

    it("handles special characters in content", () => {
      const prompt = [
        { type: "text", text: "Special chars test" },
        { type: "file_context", name: "special.txt", content: "Special: <>&\"'\n\t\r" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("Special: <>&\"'");
    });

    it("handles Unicode in ACP blocks", () => {
      const prompt = [
        { type: "text", text: "Unicode test" },
        { type: "file_context", name: "unicode.txt", content: "🚀 Unicode: café naïve résumé" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("🚀 Unicode: café naïve résumé");
    });
  });
});