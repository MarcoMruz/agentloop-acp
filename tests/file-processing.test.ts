import { describe, it, expect, beforeEach, vi } from "vitest";
import { extractPromptText, extractMarkdownFileLinks } from "../src/prompt.js";
import path from "node:path";
import { createMockFileSystem, TEST_FILES } from "./helpers/fs-mock.js";

// Mock the fs module for this test file
vi.mock('node:fs', () => ({
  default: {
    existsSync: vi.fn(),
    readFileSync: vi.fn(),
    statSync: vi.fn(),
    accessSync: vi.fn(),
    constants: {
      F_OK: 0,
      R_OK: 4,
      W_OK: 2,
      X_OK: 1,
    },
  },
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
  statSync: vi.fn(),
  accessSync: vi.fn(),
  constants: {
    F_OK: 0,
    R_OK: 4,
    W_OK: 2,
    X_OK: 1,
  },
}));

import fs from "node:fs";

const testDir = "/mock/test/dir";

describe("File Processing Integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    
    // Setup mock file system
    const mockFs = createMockFileSystem(TEST_FILES);
    (fs.existsSync as any).mockImplementation(mockFs.existsSync);
    (fs.readFileSync as any).mockImplementation(mockFs.readFileSync);
    (fs.statSync as any).mockImplementation(mockFs.statSync);
    (fs.accessSync as any).mockImplementation(mockFs.accessSync);
    
    // Ensure fs.constants is available
    (fs as any).constants = {
      F_OK: 0,
      R_OK: 4,
      W_OK: 2,
      X_OK: 1,
    };
  });

  describe("extractMarkdownFileLinks - Enhanced", () => {
    it("handles complex markdown with multiple link types", () => {
      const markdown = `
        # Project Files
        
        Check these files:
        - [Main file](small.js) - entry point
        - [Config](data.json)
        - [Styles](style.css)
        - [External link](https://example.com) - should be ignored
        - [Email](mailto:test@example.com) - should be ignored
        - [Anchor](#section) - should be ignored
        
        ## Nested paths
        - [Rust main](src/main.rs)
        - [JS helper](src/utils/helper.js)
        
        ## Invalid references
        - [Non-existent](nonexistent.js)
        - [Binary file](binary.exe) - should be filtered
        - [Traversal attempt](../../../etc/passwd) - should be blocked
      `;
      
      const result = extractMarkdownFileLinks(markdown, testDir);
      
      // Should only include valid, existing text files
      expect(result).toHaveLength(5);
      expect(result).toContain(path.join(testDir, "small.js"));
      expect(result).toContain(path.join(testDir, "data.json"));
      expect(result).toContain(path.join(testDir, "style.css"));
      expect(result).toContain(path.join(testDir, "src", "main.rs"));
      expect(result).toContain(path.join(testDir, "src", "utils", "helper.js"));
      
      // Should not include external links, binary files, or invalid paths
      expect(result).not.toContain(expect.stringContaining("example.com"));
      expect(result).not.toContain(expect.stringContaining("binary.exe"));
      expect(result).not.toContain(expect.stringContaining("etc/passwd"));
      expect(result).not.toContain(expect.stringContaining("nonexistent"));
    });

    it("respects file count limit", () => {
      // Create markdown with more files than the limit (MAX_FILE_COUNT = 10)
      const fileNames = Array.from({ length: 15 }, (_, i) => `file${i}.txt`);
      const links = fileNames.map(name => `- [File ${name}](test.txt)`).join('\n'); // Point to existing file
      const result = extractMarkdownFileLinks(links, testDir);
      
      // Should be limited to MAX_FILE_COUNT
      expect(result.length).toBeLessThanOrEqual(10);
    });

    it("handles malformed markdown gracefully", () => {
      const malformedMarkdown = `
        - [Missing closing paren](small.js
        - Missing opening bracket](data.json)
        - [Empty link text]()
        - [Empty link]
        - [Valid link](small.js)
        - [[Double brackets]](data.json)
        - [Nested [brackets]](style.css)
      `;
      
      const result = extractMarkdownFileLinks(malformedMarkdown, testDir);
      
      // Should extract what it can parse
      expect(result.length).toBeGreaterThan(0);
    });

    it("handles duplicate links correctly", () => {
      const markdown = `
        - [First ref](small.js)
        - [Second ref](./small.js)
        - [Third ref](small.js)
        - [Different file](data.json)
        - [Same file again](./data.json)
      `;
      
      const result = extractMarkdownFileLinks(markdown, testDir);
      
      // Should deduplicate
      expect(result).toHaveLength(2);
      expect(result).toContain(path.join(testDir, "small.js"));
      expect(result).toContain(path.join(testDir, "data.json"));
    });

    it("handles relative path variations", () => {
      const markdown = `
        - [Normal](small.js)
        - [With dot](./small.js)
        - [Nested](src/main.rs)
        - [Nested with dot](./src/main.rs)
        - [Deep nested](src/utils/helper.js)
        - [Deep with dot](./src/utils/helper.js)
      `;
      
      const result = extractMarkdownFileLinks(markdown, testDir);
      
      // Should resolve all variations correctly and deduplicate
      expect(result).toHaveLength(3);
      expect(result).toContain(path.join(testDir, "small.js"));
      expect(result).toContain(path.join(testDir, "src", "main.rs"));
      expect(result).toContain(path.join(testDir, "src", "utils", "helper.js"));
    });
  });

  describe("extractPromptText - File Integration", () => {
    it("processes markdown links in plain string prompts", () => {
      const prompt = `
        Please review these files:
        - [Main script](small.js)
        - [Configuration](data.json)
      `;
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("<user_message>");
      expect(result).toContain("<attached_context>");
      expect(result).toContain("[small.js]");
      expect(result).toContain("[data.json]");
      expect(result).toContain("console.log('small file');");
      expect(result).toContain('{"test": true}');
    });

    it("includes file metadata for enhanced processing", () => {
      const prompt = `Check this file: [Large file](large.py)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("<attached_context>");
      expect(result).toContain("[large.py]");
      expect(result).toContain("<!-- File metadata:");
      expect(result).toContain("Truncated: true");
    });

    it("handles oversized files gracefully", () => {
      const prompt = `Review: [Huge file](huge.txt)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("<attached_context>");
      expect(result).toContain("[huge.txt]");
      expect(result).toContain("<!-- File metadata:");
      expect(result).toContain("Error: File too large");
    });

    it("detects correct MIME types", () => {
      const prompt = `
        Check these files:
        - [TypeScript](medium.ts)
        - [JSON](data.json)
        - [YAML](config.yaml)
        - [Markdown](README.md)
        - [Shell](script.sh)
      `;
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("Type: application/typescript");
      expect(result).toContain("Type: application/json");
      expect(result).toContain("Type: application/x-yaml");
      expect(result).toContain("Type: text/markdown");
      expect(result).toContain("Type: application/x-sh");
    });

    it("combines markdown files with ACP context blocks", () => {
      const prompt = [
        { type: "text", text: "Review this code: [Helper](small.js)" },
        { type: "mention", name: "main.rs", uri: "file:///src/main.rs", text: "fn main() {}" },
        { type: "text", text: "And check: [Config](data.json)" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("<user_message>");
      expect(result).toContain("<attached_context>");
      
      // Should include markdown-linked files
      expect(result).toContain("[small.js]");
      expect(result).toContain("[data.json]");
      
      // Should include ACP mention
      expect(result).toContain("[main.rs]");
      expect(result).toContain("fn main() {}");
    });

    it("respects file processing limits", () => {
      // Create markdown with many file links (all pointing to same existing file)
      const fileLinks = Array.from({ length: 15 }, (_, i) => 
        `- [File ${i}](test.txt)`
      ).join('\n');
      
      const prompt = `Files to check:\n${fileLinks}`;
      const result = extractPromptText(prompt, testDir);
      
      // Should include limit message
      expect(result).toContain("File limit exceeded: Maximum 10 files per prompt");
    });

    it("maintains backward compatibility with existing ACP blocks", () => {
      const prompt = [
        { type: "text", text: "Fix this issue" },
        { type: "file_context", name: "bug.js", content: "function bug() { throw new Error(); }" },
        { type: "resource", uri: "file:///test.rs", content: "fn test() {}" },
        { type: "mention", name: "lib.py", text: "import sys" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("<user_message>");
      expect(result).toContain("Fix this issue");
      expect(result).toContain("<attached_context>");
      
      // All context blocks should be preserved
      expect(result).toContain("[bug.js]");
      expect(result).toContain("function bug()");
      expect(result).toContain("[file:///test.rs]"); // Resource blocks show full URI
      expect(result).toContain("fn test()");
      expect(result).toContain("[lib.py]");
      expect(result).toContain("import sys");
    });

    it("handles mixed content gracefully", () => {
      const prompt = [
        { type: "text", text: "Check markdown file: [JSON data](data.json)" },
        { type: "unknown_type", data: "should be ignored" },
        { type: "file_context", name: "existing.js", content: "// existing context" },
        { type: "text", text: "Also review: [CSS styles](style.css)" }
      ];
      
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("<user_message>");
      expect(result).toContain("<attached_context>");
      
      // Should include markdown files
      expect(result).toContain("[data.json]");
      expect(result).toContain("[style.css]");
      
      // Should include ACP context
      expect(result).toContain("[existing.js]");
      expect(result).toContain("// existing context");
      
      // Unknown types should be ignored
      expect(result).not.toContain("should be ignored");
    });

    it("handles errors in markdown file processing", () => {
      const prompt = `
        Valid file: [Good](small.js)
        Invalid file: [Bad](nonexistent.txt)
        Binary file: [Binary](binary.exe)
        Traversal: [Evil](../../../etc/passwd)
      `;
      
      const result = extractPromptText(prompt, testDir);
      
      // Should only include the valid file in context
      expect(result).toContain("[small.js]");
      expect(result).toContain("console.log('small file');");
      
      // Original text preserved but invalid files not in attached_context
      const contextSection = result.split("<attached_context>")[1] || "";
      expect(contextSection).not.toContain("[nonexistent.txt]");
      expect(contextSection).not.toContain("[binary.exe]");
      expect(contextSection).not.toContain("[Evil]");
      expect(contextSection).not.toContain("passwd");
    });

    it("preserves file URIs in context", () => {
      const prompt = `Check: [Test file](small.js)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain(`[small.js] (file://${path.join(testDir, "small.js")})`);
    });

    it("handles empty markdown gracefully", () => {
      const prompt = "No files mentioned here.";
      const result = extractPromptText(prompt, testDir);
      
      // Should return plain text since no files found
      expect(result).toBe("No files mentioned here.");
      expect(result).not.toContain("<user_message>");
      expect(result).not.toContain("<attached_context>");
    });
  });

  describe("Line Truncation", () => {
    it("truncates files exceeding line limit", () => {
      const prompt = `Check: [Long file](large.py)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("truncated, 2000 lines total, showing first 1000");
      expect(result).toContain("Truncated: true");
    });

    it("preserves content for files within line limit", () => {
      const prompt = `Check: [Medium file](medium.ts)`;
      const result = extractPromptText(prompt, testDir);
      
      // Should not be truncated (50 lines < 1000 limit)
      expect(result).not.toContain("truncated");
      expect(result).not.toContain("Truncated: true");
    });
  });
});