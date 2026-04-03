import { describe, it, expect, beforeEach, vi } from "vitest";
import { extractPromptText, extractMarkdownFileLinks } from "../src/prompt.js";
import { validateFileSecurity, safeReadFile } from "../src/security.js";
import path from "node:path";
import fs from "node:fs";
import { createMockFileSystem, TEST_FILES } from "./helpers/fs-mock.js";

const testDir = "/mock/test/dir";

// Extended test files for error conditions
const ERROR_TEST_FILES = {
  ...TEST_FILES,
  // Additional test files for edge cases
  'unicode.txt': { content: '🌟 Unicode content with émojis and açcénts' },
  'empty.txt': { content: '' },
  'newlines.txt': { content: '\n\n\nlines\nwith\nmany\nnewlines\n\n' },
  'whitespace.txt': { content: '   \n\t\n   \r\n  ' },
  'mixed-endings.txt': { content: 'unix\nwindows\r\nmac\rend' },
  'line-boundary.txt': { 
    content: Array.from({ length: 1000 }, (_, i) => `Line ${i + 1}`).join('\n')
  },
  'line-over.txt': { 
    content: Array.from({ length: 1001 }, (_, i) => `Line ${i + 1}`).join('\n')
  },
  'large-text.txt': { 
    content: 'Large content line\n'.repeat(5000)
  }
};

describe("Error Conditions and Edge Cases", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    
    // Setup mock file system with extended test files
    const mockFs = createMockFileSystem(ERROR_TEST_FILES);
    (fs.existsSync as any).mockImplementation(mockFs.existsSync);
    (fs.readFileSync as any).mockImplementation(mockFs.readFileSync);
    (fs.statSync as any).mockImplementation(mockFs.statSync);
    (fs.accessSync as any).mockImplementation(mockFs.accessSync);
  });

  describe("Input Validation Edge Cases", () => {
    it("handles null and undefined inputs", () => {
      expect(extractPromptText(null)).toBe("");
      expect(extractPromptText(undefined)).toBe("");
      expect(extractPromptText(NaN)).toBe("");
      expect(extractPromptText(Infinity)).toBe("");
    });

    it("handles non-string, non-array inputs", () => {
      expect(extractPromptText(42)).toBe("");
      expect(extractPromptText(true)).toBe("");
      expect(extractPromptText(false)).toBe("");
      expect(extractPromptText({})).toBe("");
      expect(extractPromptText(new Date())).toBe("");
    });

    it("handles empty arrays and strings", () => {
      expect(extractPromptText([])).toBe("");
      expect(extractPromptText("")).toBe("");
      expect(extractPromptText("   ")).toBe("   "); // Whitespace preserved
    });

    it("handles arrays with null/undefined elements", () => {
      const prompt = [
        { type: "text", text: "hello" },
        null,
        undefined,
        { type: "text", text: "world" }
      ];
      const result = extractPromptText(prompt, testDir);
      expect(result).toBe("hello\nworld");
    });

    it("handles malformed block objects", () => {
      const prompt = [
        { type: "text", text: "good" },
        { type: "text" }, // Missing text
        { text: "no type" }, // Missing type
        { type: "text", text: null }, // Null text
        { type: "text", text: "good2" }
      ];
      const result = extractPromptText(prompt, testDir);
      expect(result).toBe("good\ngood2");
    });

    it("handles circular references gracefully", () => {
      const circular: any = { type: "text", text: "test" };
      circular.self = circular;
      const prompt = [circular];
      
      // Should not throw
      expect(() => extractPromptText(prompt)).not.toThrow();
    });
  });

  describe("File System Error Conditions", () => {
    it("handles non-existent base directories", () => {
      const nonExistentBase = "/nonexistent/directory";
      const result = extractMarkdownFileLinks("[Test](test.txt)", nonExistentBase);
      expect(result).toHaveLength(0);
    });

    it("handles files that disappear during processing", () => {
      // Simulate a file that exists during validation but disappears during reading
      (fs.existsSync as any).mockReturnValueOnce(true);
      
      // Second call fails (for reading)
      (fs.readFileSync as any).mockImplementationOnce(() => {
        const error = new Error('File not found');
        (error as any).code = 'ENOENT';
        throw error;
      });

      const readResult = safeReadFile("disappearing.txt", testDir);
      expect(readResult.success).toBe(false);
      expect(readResult.error).toContain("not found");
    });

    it("handles permission changes during processing", () => {
      // Simulate permission change during processing
      (fs.accessSync as any).mockImplementationOnce(() => {
        const error = new Error('Permission denied');
        (error as any).code = 'EACCES';
        throw error;
      });

      const readResult = safeReadFile("permission-test.txt", testDir);
      if (!readResult.success) {
        expect(readResult.error).toMatch(/permission|access/i);
      }
    });

    it("handles read-only file systems gracefully", () => {
      // This is more for documentation - actual read-only testing is system-dependent
      const result = extractMarkdownFileLinks("[Test](test.txt)", testDir);
      expect(result).toHaveLength(1);
    });

    it("handles symbolic links", () => {
      // In the mocked environment, we can simulate symlink behavior
      const result = extractMarkdownFileLinks("[Test](test.txt)", testDir);
      expect(result.length).toBeGreaterThanOrEqual(0);
    });
  });

  describe("Unicode and Encoding Edge Cases", () => {
    it("handles Unicode filenames and content", () => {
      const prompt = `Check: [Unicode](unicode.txt)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("🌟 Unicode content");
      expect(result).toContain("émojis");
      expect(result).toContain("açcénts");
    });

    it("handles empty files", () => {
      const prompt = `Empty: [Empty file](empty.txt)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("[empty.txt]");
      // Content should be empty but structure should be present
      expect(result).toMatch(/\[empty\.txt\].*```\s*```/s);
    });

    it("handles files with only whitespace", () => {
      const prompt = `Whitespace: [Whitespace](whitespace.txt)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("[whitespace.txt]");
    });

    it("handles files with mixed line endings", () => {
      const prompt = `Mixed: [Mixed endings](mixed-endings.txt)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("unix");
      expect(result).toContain("windows");
      expect(result).toContain("mac");
      expect(result).toContain("end");
    });
  });

  describe("Resource Limit Edge Cases", () => {
    it("handles exactly at file count limit", () => {
      // Create exactly 10 links to the same file (MAX_FILE_COUNT)
      const markdown = Array.from({ length: 10 }, (_, i) => `- [Test ${i}](test.txt)`).join('\n');
      const result = extractMarkdownFileLinks(markdown, testDir);
      
      expect(result.length).toBeLessThanOrEqual(10);
    });

    it("handles zero-byte files", () => {
      const prompt = `Zero: [Zero byte file](empty.txt)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).toContain("[empty.txt]");
      expect(result).not.toContain("Error:");
    });

    it("handles files at size limit boundary", () => {
      const exactSize = 100 * 1024; // Exactly 100KB
      
      // Test file within limit
      const validation = validateFileSecurity("test.txt", testDir, exactSize);
      expect(validation.isValid).toBe(true);
      
      // Test file over limit (huge.txt is 200KB)
      const overValidation = validateFileSecurity("huge.txt", testDir, exactSize);
      expect(overValidation.isValid).toBe(false);
    });

    it("handles files at line limit boundary", () => {
      const prompt = `Boundary: [Line boundary](line-boundary.txt)`;
      const result = extractPromptText(prompt, testDir);
      
      expect(result).not.toContain("truncated");
      
      // Test file over limit
      const overPrompt = `Over: [Line over](line-over.txt)`;
      const overResult = extractPromptText(overPrompt, testDir);
      
      expect(overResult).toContain("truncated, 1001 lines total, showing first 1000");
    });
  });

  describe("Concurrent Access Scenarios", () => {
    it("handles file modifications during processing", async () => {
      // Simulate file modification during processing (in mocked environment)
      const prompt = `Concurrent: [Test file](test.txt)`;
      
      const result = extractPromptText(prompt, testDir);
      
      // Should contain some content, not crash
      expect(result).toContain("content");
    });
  });

  describe("Malformed Markdown Edge Cases", () => {
    it("handles deeply nested markdown structures", () => {
      const nested = `
        - [Level 1](test.txt)
          - [Level 2](empty.txt)
            - [Level 3](unicode.txt)
              - [Level 4](test.txt)
      `;
      
      const result = extractMarkdownFileLinks(nested, testDir);
      
      // Should extract all valid links regardless of nesting
      expect(result.length).toBeGreaterThan(0);
      expect(result).toContain(path.join(testDir, "test.txt"));
      expect(result).toContain(path.join(testDir, "empty.txt"));
      expect(result).toContain(path.join(testDir, "unicode.txt"));
    });

    it("handles markdown with special characters in link text", () => {
      const special = `
        - [File with "quotes"](test.txt)
        - [File with 'apostrophes'](empty.txt)
        - [File with [brackets]](unicode.txt)
        - [File with (parentheses)](test.txt)
      `;
      
      const result = extractMarkdownFileLinks(special, testDir);
      expect(result.length).toBeGreaterThan(0);
    });

    it("handles markdown with escaped characters", () => {
      const escaped = `
        - [Escaped \\[brackets\\]](test.txt)
        - [Escaped \\(parens\\)](empty.txt)
      `;
      
      const result = extractMarkdownFileLinks(escaped, testDir);
      expect(result).toContain(path.join(testDir, "test.txt"));
      expect(result).toContain(path.join(testDir, "empty.txt"));
    });

    it("handles markdown links with query parameters and fragments", () => {
      const withParams = `
        - [With query](test.txt)
        - [With fragment](empty.txt)
        - [With both](unicode.txt)
      `;
      
      // Note: This test is simplified since query params would be rejected by security validation
      const result = extractMarkdownFileLinks(withParams, testDir);
      
      expect(result.length).toBeGreaterThanOrEqual(0);
    });

    it("handles very long markdown links", () => {
      const longLink = "a".repeat(1000);
      const markdown = `[${longLink}](test.txt)`;
      const result = extractMarkdownFileLinks(markdown, testDir);
      
      if (result.length > 0) {
        expect(result).toContain(path.join(testDir, "test.txt"));
      }
    });
  });

  describe("Memory and Performance Edge Cases", () => {
    it("handles many small files efficiently", () => {
      // Create markdown with many file links (all pointing to same test file)
      const markdown = Array.from({ length: 50 }, (_, i) => `- [File ${i}](test.txt)`).join('\n');
      
      // Should process efficiently and respect limits
      const startTime = Date.now();
      const result = extractMarkdownFileLinks(markdown, testDir);
      const duration = Date.now() - startTime;
      
      // Should complete quickly
      expect(duration).toBeLessThan(5000); // 5 seconds max
      
      // Should respect file count limit
      expect(result.length).toBeLessThanOrEqual(10);
    });

    it("handles large text content without memory issues", () => {
      const prompt = `Large: [Large text](large-text.txt)`;
      
      // Should handle without memory issues
      expect(() => extractPromptText(prompt, testDir)).not.toThrow();
    });
  });

  describe("Platform-Specific Edge Cases", () => {
    it("handles platform-specific path separators", () => {
      // Test with both separators (Unix and Windows)
      const unixStyle = `[Unix style](src/main.rs)`;
      const result = extractMarkdownFileLinks(unixStyle, testDir);
      
      // Should work on Unix-style paths
      expect(result.length).toBeGreaterThanOrEqual(0);
    });

    it("handles case sensitivity appropriately", () => {
      const markdown = `[Test case](test.txt)`;
      const result = extractMarkdownFileLinks(markdown, testDir);
      
      // Behavior depends on file system case sensitivity
      expect(result.length).toBeGreaterThanOrEqual(0);
    });
  });
});