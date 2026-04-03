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

describe("extractPromptText", () => {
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

  it("wraps in XML when resource_link blocks are present", () => {
    // resource_link: ACP type for file references, fields at top level
    const prompt = [
      { type: "text", text: "Look at this file" },
      { type: "resource_link", name: "main.rs", uri: "file:///src/main.rs" },
    ];
    const result = extractPromptText(prompt);
    expect(result).toContain("<user_message>");
    expect(result).toContain("Look at this file");
    expect(result).toContain("<attached_context>");
    expect(result).toContain("[main.rs]");
    // Bare path — directly usable by AgentLoop's tools
    expect(result).toContain("/src/main.rs");
    expect(result).not.toContain("file://");
  });

  it("wraps in XML when resource_link with name only is present", () => {
    const prompt = [
      { type: "text", text: "Review this code" },
      { type: "resource_link", name: "auth.rs", uri: "file:///src/auth.rs" },
    ];
    const result = extractPromptText(prompt);
    expect(result).toContain("<user_message>");
    expect(result).toContain("<attached_context>");
    expect(result).toContain("[auth.rs]");
    expect(result).toContain("/src/auth.rs");
  });

  it("wraps in XML when resource (embedded) blocks are present", () => {
    // resource: ACP EmbeddedResource, data nested under "resource" field
    const prompt = [
      { type: "text", text: "Check this" },
      { type: "resource", resource: { uri: "file:///docs/api.md", text: "# API Documentation" } },
    ];
    const result = extractPromptText(prompt);
    expect(result).toContain("<user_message>");
    expect(result).toContain("<attached_context>");
    expect(result).toContain("[api.md]");
    expect(result).toContain("/docs/api.md");
    // Content is NOT embedded — agent uses its own tools to read files
    expect(result).not.toContain("# API Documentation");
    expect(result).not.toContain("file://");
  });

  it("handles resource blocks with URI only (no inline text)", () => {
    const prompt = [
      { type: "text", text: "External resource" },
      { type: "resource", resource: { uri: "file:///nonexistent.rs" } },
    ];
    const result = extractPromptText(prompt);
    expect(result).toContain("<user_message>");
    expect(result).toContain("<attached_context>");
    expect(result).toContain("[nonexistent.rs]");
    expect(result).toContain("/nonexistent.rs");
  });

  it("handles multiple resource block types together", () => {
    const prompt = [
      { type: "text", text: "Multi-context test" },
      { type: "resource_link", name: "utils.js", uri: "file:///src/utils.js" },
      { type: "resource_link", name: "types.ts", uri: "file:///src/types.ts" },
      { type: "resource", resource: { uri: "file:///README.md", text: "# Project" } },
    ];
    const result = extractPromptText(prompt);

    expect(result).toContain("<user_message>");
    expect(result).toContain("Multi-context test");
    expect(result).toContain("<attached_context>");
    expect(result).toContain("[utils.js]");
    expect(result).toContain("[types.ts]");
    expect(result).toContain("[README.md]");
    // Content is NOT embedded
    expect(result).not.toContain("# Project");
    expect(result).not.toContain("file://");
  });

  it("ignores blocks with missing required fields", () => {
    const prompt = [
      { type: "text", text: "Valid message" },
      { type: "resource_link" }, // Missing uri
      { type: "resource" },      // Missing resource field
      { type: "text", text: "Another valid message" },
    ];
    const result = extractPromptText(prompt);
    expect(result).toBe("Valid message\nAnother valid message");
  });

  it("handles unknown block types gracefully", () => {
    const prompt = [
      { type: "text", text: "Known type" },
      { type: "unknown_type", data: "should be ignored" },
      { type: "resource_link", name: "valid.js", uri: "file:///valid.js" },
    ];
    const result = extractPromptText(prompt);

    expect(result).toContain("Known type");
    expect(result).toContain("[valid.js]");
    expect(result).not.toContain("should be ignored");
  });

  it("preserves whitespace and formatting in text content", () => {
    const prompt = [
      { type: "text", text: "  Indented text  \n  with newlines  " },
      { type: "resource_link", name: "formatted.py", uri: "file:///formatted.py" },
    ];
    const result = extractPromptText(prompt);

    expect(result).toContain("  Indented text  \n  with newlines  ");
    expect(result).toContain("[formatted.py]");
  });
});

describe("extractMarkdownFileLinks", () => {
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

  it("extracts basic markdown links", () => {
    const markdown = "[Test file](test.txt)";
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result).toEqual([path.join(testDir, "test.txt")]);
  });

  it("extracts multiple links", () => {
    const markdown = `
      Check these files:
      - [Config](data.json)
      - [Script](small.js)
    `;
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result).toHaveLength(2);
    expect(result).toContain(path.join(testDir, "data.json"));
    expect(result).toContain(path.join(testDir, "small.js"));
  });

  it("ignores external URLs", () => {
    const markdown = `
      - [Local file](test.txt)
      - [External site](https://example.com)
      - [Email](mailto:test@example.com)
    `;
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result).toHaveLength(1);
    expect(result).toContain(path.join(testDir, "test.txt"));
  });

  it("filters by supported file extensions", () => {
    const markdown = `
      - [Text file](test.txt)
      - [Binary file](binary.bin)
      - [Non-existent](nonexistent.js)
    `;
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result).toHaveLength(1);
    expect(result).toContain(path.join(testDir, "test.txt"));
  });

  it("protects against path traversal", () => {
    const markdown = `
      - [Good file](test.txt)
      - [Traversal attempt](../../../etc/passwd)
      - [Another traversal](../../test.ts)
    `;
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result).toHaveLength(1);
    expect(result).toContain(path.join(testDir, "test.txt"));
  });

  it("handles malformed markdown gracefully", () => {
    const malformed = `
      - [Missing closing paren](test.txt
      - Missing opening bracket](data.json)
      - [Empty link]()
      - [Valid link](test.txt)
    `;
    const result = extractMarkdownFileLinks(malformed, testDir);
    expect(result.length).toBeGreaterThan(0);
  });

  it("deduplicates identical file paths", () => {
    const markdown = `
      - [First reference](test.txt)
      - [Second reference](test.txt)
      - [With current dir](./test.txt)
    `;
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result).toHaveLength(1);
    expect(result).toContain(path.join(testDir, "test.txt"));
  });

  it("respects the file count limit", () => {
    // Create markdown with more than 10 file references
    const links = Array.from({ length: 15 }, (_, i) => `[File ${i}](test.txt)`);
    const markdown = links.join('\n');
    
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result.length).toBeLessThanOrEqual(10);
  });

  it("handles nested directory paths", () => {
    const markdown = `
      - [Nested file](src/main.rs)
      - [Deep nested](src/utils/helper.js)
    `;
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result).toHaveLength(2);
    expect(result).toContain(path.join(testDir, "src", "main.rs"));
    expect(result).toContain(path.join(testDir, "src", "utils", "helper.js"));
  });

  it("returns empty array for no links found", () => {
    const markdown = "No markdown links here, just plain text.";
    const result = extractMarkdownFileLinks(markdown, testDir);
    expect(result).toEqual([]);
  });

  it("handles empty or null input", () => {
    expect(extractMarkdownFileLinks("", testDir)).toEqual([]);
    expect(extractMarkdownFileLinks(null as any, testDir)).toEqual([]);
    expect(extractMarkdownFileLinks(undefined as any, testDir)).toEqual([]);
  });
});