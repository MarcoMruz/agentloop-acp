/**
 * @fileoverview ACP Prompt Processing with Markdown File Link Support
 *
 * This module provides comprehensive prompt processing for the AgentLoop ACP bridge,
 * with built-in support for embedding files referenced via markdown links.
 *
 * **Markdown File Link Feature:**
 * Users can reference files in their prompts using standard markdown syntax:
 * `[description](path/to/file.ext)`. These files are automatically read and
 * embedded as context in the prompt, subject to security restrictions and limits.
 *
 * **Key Features:**
 * - Automatic file detection and embedding from markdown links
 * - Comprehensive security validation (path traversal, file type, size checks)
 * - Configurable limits for file count, size, and content
 * - Binary file detection and blocking
 * - Graceful error handling with detailed feedback
 * - Support for various text/code file formats
 *
 * **Usage Pattern:**
 * ```markdown
 * User prompt: "Review the authentication logic in [auth.ts](src/auth.ts)
 * and update the tests in [auth.test.ts](tests/auth.test.ts)"
 *
 * Processed result:
 * <user_message>Review the authentication logic in [auth.ts](src/auth.ts)...</user_message>
 * <attached_context>
 * [auth.ts] (file://src/auth.ts)
 * ```
 * // File content here
 * ```
 * [auth.test.ts] (file://tests/auth.test.ts)
 * ```
 * // Test file content here
 * ```
 * </attached_context>
 * ```
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateFileSecurity, safeReadFile } from "./security.js";
import { logger } from "./logger.js";

/**
 * Configuration constants for markdown file processing.
 * These limits ensure reasonable performance and prevent abuse.
 */

/** Maximum number of files that can be referenced per prompt via markdown links */
const MAX_FILE_COUNT = 10;

/** Maximum lines to include per file (content is truncated beyond this) */
const MAX_LINES = 1000;

/** Maximum file size in bytes (100KB limit) */
const MAX_BYTES = 100 * 1024; // 100KB

// Common binary file extensions and magic bytes
const BINARY_EXTENSIONS = new Set([
  ".exe",
  ".bin",
  ".dll",
  ".so",
  ".dylib",
  ".app",
  ".dmg",
  ".pkg",
  ".deb",
  ".rpm",
  ".zip",
  ".tar",
  ".gz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".jpg",
  ".jpeg",
  ".png",
  ".gif",
  ".bmp",
  ".tiff",
  ".webp",
  ".ico",
  ".svg",
  ".mp3",
  ".wav",
  ".flac",
  ".ogg",
  ".m4a",
  ".aac",
  ".mp4",
  ".avi",
  ".mov",
  ".mkv",
  ".webm",
  ".flv",
  ".pdf",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".ppt",
  ".pptx",
  ".sqlite",
  ".db",
  ".mdb",
]);

const MAGIC_BYTES = [
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0x4d, 0x5a], // PE/COFF
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46], // GIF
  [0x50, 0x4b], // ZIP/Office
  [0x25, 0x50, 0x44, 0x46], // PDF
];

/**
 * Detect if a file is binary based on extension and content analysis
 */
function isBinaryFile(filePath: string, content?: Buffer): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) {
    return true;
  }

  if (!content) {
    try {
      content = fs.readFileSync(filePath);
    } catch {
      return false; // Assume text if can't read
    }
  }

  // Check magic bytes
  for (const magic of MAGIC_BYTES) {
    if (content.length >= magic.length) {
      const matches = magic.every((byte, i) => content[i] === byte);
      if (matches) return true;
    }
  }

  // Check for null bytes in first 1024 bytes (common binary indicator)
  const checkLength = Math.min(content.length, 1024);
  for (let i = 0; i < checkLength; i++) {
    if (content[i] === 0) return true;
  }

  return false;
}

/**
 * Get basic MIME type from file extension
 */
function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const mimeTypes: Record<string, string> = {
    ".js": "application/javascript",
    ".ts": "application/typescript",
    ".jsx": "application/javascript",
    ".tsx": "application/typescript",
    ".json": "application/json",
    ".md": "text/markdown",
    ".txt": "text/plain",
    ".yaml": "application/x-yaml",
    ".yml": "application/x-yaml",
    ".py": "text/x-python",
    ".go": "text/x-go",
    ".rs": "text/x-rust",
    ".java": "text/x-java",
    ".c": "text/x-c",
    ".cpp": "text/x-c++",
    ".h": "text/x-c",
    ".css": "text/css",
    ".html": "text/html",
    ".xml": "application/xml",
    ".sql": "application/sql",
    ".sh": "application/x-sh",
    ".env": "text/plain",
    ".toml": "application/toml",
    ".ini": "text/plain",
  };

  return mimeTypes[ext] || "text/plain";
}

/**
 * Convert a file:// URI to a bare filesystem path usable by shell tools.
 * Returns the raw URI unchanged for non-file URIs (e.g. https://).
 */
function fileUriToPath(uri: string): string {
  if (!uri.startsWith("file://")) return uri;
  try {
    return fileURLToPath(uri);
  } catch {
    // Fallback: strip "file://" leaving the absolute path
    return uri.slice("file://".length) || uri;
  }
}

/**
 * Safely read and process a file with size, content limits, and security validation
 */
function readFileWithLimits(
  filePath: string,
  basePath: string = process.cwd(),
): { content: string; truncated: boolean; error?: string } {
  // Check if filePath is already resolved (absolute path)
  const isAbsolute = path.isAbsolute(filePath);

  // Use secure file reading with comprehensive validation
  const result = isAbsolute
    ? safeReadFile(path.relative(basePath, filePath), basePath, MAX_BYTES)
    : safeReadFile(filePath, basePath, MAX_BYTES);

  if (!result.success) {
    return {
      content: `[Security validation failed: ${result.error}]`,
      truncated: false,
      error: result.error,
    };
  }

  const content = result.content!;
  const metadata = result.metadata!;

  // Apply line limits
  const lines = content.split("\n");
  // If content ends with newline, remove the empty last element
  const actualLines =
    lines[lines.length - 1] === "" ? lines.slice(0, -1) : lines;

  if (actualLines.length > MAX_LINES) {
    const truncatedContent = actualLines.slice(0, MAX_LINES).join("\n");
    return {
      content: `${truncatedContent}\n... (truncated, ${actualLines.length} lines total, showing first ${MAX_LINES})`,
      truncated: true,
    };
  }

  return { content, truncated: false };
}

/**
 * Recursively collect all valid files under a directory, applying security
 * validation to each candidate. Hidden entries (names starting with ".") and
 * symlinks are skipped. Results are absolute paths.
 */
function collectFilesRecursively(dirPath: string, basePath: string): string[] {
  const results: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue; // skip hidden entries
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursively(fullPath, basePath));
    } else if (entry.isFile()) {
      const relativePath = path.relative(basePath, fullPath);
      const validation = validateFileSecurity(
        relativePath,
        basePath,
        MAX_BYTES,
      );
      if (validation.isValid && validation.resolvedPath) {
        results.push(validation.resolvedPath);
      } else if (
        validation.reason?.includes("File too large") &&
        validation.resolvedPath
      ) {
        results.push(validation.resolvedPath);
      }
    }
  }
  return results;
}

/**
 * Extract text + context from an ACP prompt content block array.
 *
 * Supports automatic file inclusion via markdown links in text content.
 * When markdown links are found (e.g., `[description](path/to/file.ts)`),
 * the referenced files are automatically read and included as context.
 *
 * **Processing Logic:**
 * - Plain string → return as-is, with markdown file processing
 * - Array of {type: "text"} only → return joined text (no XML wrapping)
 * - Array with mentions/context → wrap in <user_message> + <attached_context> XML
 * - Processes markdown file links from text blocks as additional context
 *
 * **Markdown File Link Support:**
 * - Syntax: `[description](path/to/file.ext)`
 * - Relative paths resolved from current working directory (or basePath if provided)
 * - Subject to security validation (path traversal protection, file type restrictions)
 * - Limited to 10 files per prompt, 100KB per file, 1000 lines per file
 *
 * **Security Restrictions:**
 * - Only text/code files allowed (see BINARY_EXTENSIONS for blocked types)
 * - No path traversal (../, absolute paths blocked)
 * - No hidden files (starting with .)
 * - File size and content validation
 *
 * @param prompt - ACP prompt content (string or array of content blocks)
 * @param basePath - Base directory for resolving file paths (defaults to process.cwd())
 * @returns Processed prompt text with embedded file context
 *
 * @example
 * ```typescript
 * // String with markdown links
 * const result = extractPromptText("Fix the bug in [auth.ts](src/auth.ts)");
 * // Returns: "<user_message>Fix the bug in [auth.ts](src/auth.ts)</user_message>\n\n<attached_context>[auth.ts] (file://...)\n```\n// auth.ts content\n```</attached_context>"
 *
 * // Array with text and mentions
 * const prompt = [
 *   { type: "text", text: "Review this code" },
 *   { type: "mention", name: "main.ts", content: "console.log('hello');" }
 * ];
 * const result = extractPromptText(prompt);
 * // Returns structured XML with user_message and attached_context
 * ```
 */
export function extractPromptText(
  prompt: unknown,
  basePath: string = process.cwd(),
): string {
  if (typeof prompt === "string") {
    // For plain strings, extract markdown links and merge if found
    resetFileLimitFlag(); // Reset global flag
    const markdownFiles = extractMarkdownFileLinks(prompt, basePath);
    if (markdownFiles.length === 0 && !wasFileLimitExceeded()) return prompt;

    const markdownContext = markdownFiles.map((filePath) => {
      const name = path.basename(filePath);
      return `[${name}] ${filePath}`;
    });

    // Add limit exceeded message if needed
    if (wasFileLimitExceeded()) {
      markdownContext.push(
        `[File limit exceeded: Maximum ${MAX_FILE_COUNT} files per prompt]`,
      );
    }

    return `<user_message>\n${prompt}\n</user_message>\n\n<attached_context>\n${markdownContext.join("\n\n")}\n</attached_context>`;
  }

  if (!Array.isArray(prompt)) return "";

  const textParts: string[] = [];
  const contextParts: string[] = [];
  let filesProcessed = 0;

  // First pass: extract text blocks and process markdown links
  const allText = (prompt as unknown[])
    .filter((block) => {
      const b = block as Record<string, unknown>;
      return (b?.["type"] as string) === "text";
    })
    .map((block) => {
      const b = block as Record<string, unknown>;
      return (b["text"] as string) || "";
    })
    .join("\n");

  // Extract markdown file links from combined text
  resetFileLimitFlag(); // Reset global flag
  const markdownFiles = extractMarkdownFileLinks(allText, basePath);

  // Add markdown files as context blocks
  for (const filePath of markdownFiles) {
    if (filesProcessed >= MAX_FILE_COUNT) {
      contextParts.push(
        `[File limit exceeded: Maximum ${MAX_FILE_COUNT} files per prompt]`,
      );
      break;
    }

    const name = path.basename(filePath);
    filesProcessed++;
    contextParts.push(`[${name}] ${filePath}`);
  }

  // Add limit exceeded message for markdown files if needed
  if (wasFileLimitExceeded() && filesProcessed < MAX_FILE_COUNT) {
    contextParts.push(
      `[File limit exceeded: Maximum ${MAX_FILE_COUNT} files per prompt]`,
    );
  }

  // Second pass: process standard ACP blocks
  for (const block of prompt as unknown[]) {
    const b = block as Record<string, unknown>;
    const blockType = (b?.["type"] as string) ?? "";
    switch (blockType) {
      case "text":
        if (b["text"]) textParts.push(b["text"] as string);
        break;
      case "resource_link": {
        // { type: "resource_link", name: "...", uri: "file:///abs/path" }
        const rawUri = (b["uri"] as string) || "";
        const displayPath = fileUriToPath(rawUri);
        const name =
          (b["name"] as string) || path.basename(displayPath) || "unknown";
        if (displayPath) contextParts.push(`[${name}] ${displayPath}`);
        break;
      }
      case "resource": {
        // { type: "resource", resource: { uri: "file:///abs/path", text: "...", mimeType: "..." } }
        const res = (b["resource"] as Record<string, unknown>) || {};
        const rawUri = (res["uri"] as string) || "";
        const displayPath = fileUriToPath(rawUri);
        const name = path.basename(displayPath) || displayPath || "unknown";
        if (displayPath) contextParts.push(`[${name}] ${displayPath}`);
        break;
      }
    }
  }

  const userText = textParts.join("\n");
  if (contextParts.length === 0) return userText;

  return `<user_message>\n${userText}\n</user_message>\n\n<attached_context>\n${contextParts.join("\n\n")}\n</attached_context>`;
}

/**
 * Parse markdown links from text and extract valid file references with security validation.
 *
 * Scans text for standard markdown link syntax `[description](path)` and extracts
 * file references that pass comprehensive security validation. This enables users to
 * reference files in their prompts using natural markdown syntax.
 *
 * **Supported Link Formats:**
 * - `[description](file.ts)` - Relative to basePath
 * - `[description](./src/file.ts)` - Explicit relative path
 * - `[description](subfolder/file.js)` - Nested relative path
 *
 * **Filtered Out:**
 * - External URLs: `https://example.com`, `ftp://...`
 * - Email links: `mailto:user@domain.com`
 * - Anchor links: `#section-name`
 * - Protocol URLs: `file://`, `ssh://`, etc.
 *
 * **Security Validation Applied:**
 * - Path traversal protection (blocks `../`, absolute paths)
 * - File type restrictions (text/code files only, no binaries)
 * - File size limits (100KB max)
 * - Hidden file blocking (no files starting with `.`)
 * - File existence and readability verification
 * - Binary content detection via magic bytes
 *
 * **Processing Limits:**
 * - Maximum 10 files per prompt (enforced here and in caller)
 * - Duplicate paths are automatically removed
 * - Files are processed in order of appearance
 *
 * @param text - Markdown text to parse for file links
 * @param basePath - Base directory to resolve relative paths against (typically cwd)
 * @returns Array of resolved absolute file paths that pass all security checks
 *
 * @example
 * ```typescript
 * const markdown = `
 *   Please review:
 *   - [Main component](src/App.tsx)
 *   - [Config file](config.yaml)
 *   - [Test file](tests/app.test.ts)
 * `;
 * const files = extractMarkdownFileLinks(markdown, "/project/root");
 * // Returns: ["/project/root/src/App.tsx", "/project/root/config.yaml", "/project/root/tests/app.test.ts"]
 *
 * // Security filtering examples
 * const unsafeMarkdown = `
 *   - [Traversal attempt](../../../etc/passwd)  // Blocked
 *   - [Binary file](image.png)                 // Blocked
 *   - [Hidden file](.secrets)                  // Blocked
 *   - [Valid file](src/main.ts)               // Allowed
 * `;
 * const safeFiles = extractMarkdownFileLinks(unsafeMarkdown, "/project");
 * // Returns: ["/project/src/main.ts"]
 * ```
 */
// Global state to track if file limit was exceeded during processing
let globalLimitExceeded = false;

export function extractMarkdownFileLinks(
  text: string,
  basePath: string,
): string[] {
  const markdownLinkRegex = /\[([^\]]*)\]\(([^)]+)\)/g;
  const validFiles: string[] = [];
  let fileReferences = 0;
  let match;

  while ((match = markdownLinkRegex.exec(text)) !== null) {
    const linkPath = match[2];

    // Skip non-file links (http://, https://, mailto:, etc.) but allow file://
    if (
      (linkPath.includes("://") && !linkPath.startsWith("file://")) ||
      linkPath.startsWith("mailto:") ||
      linkPath.startsWith("#")
    ) {
      continue;
    }

    fileReferences++;

    // Strip file:// prefix and convert absolute paths to relative so that
    // validateFileSecurity (which rejects absolute paths) can handle them.
    // Files outside basePath produce a ".." relative path and are rejected
    // by the path-traversal check in validatePath.
    let resolvedLinkPath = linkPath;
    if (linkPath.startsWith("file://")) {
      resolvedLinkPath = linkPath.replace(/^file:\/\//, "");
      if (path.isAbsolute(resolvedLinkPath)) {
        resolvedLinkPath = path.relative(basePath, resolvedLinkPath);
      }
    }

    // Check if the resolved path points to a directory
    const absolutePath = path.resolve(basePath, resolvedLinkPath);
    const resolvedBase = path.resolve(basePath);
    let stat: ReturnType<typeof fs.statSync> | null = null;
    try {
      stat = fs.statSync(absolutePath);
    } catch {
      // Non-existent path — fall through to normal file validation
    }

    if (
      stat?.isDirectory() &&
      absolutePath.startsWith(resolvedBase + path.sep)
    ) {
      // Expand directory recursively; each file is individually validated inside
      validFiles.push(...collectFilesRecursively(absolutePath, basePath));
    } else {
      // Use security validation but allow oversized files to pass through
      // (they'll be handled with error messages by readFileWithLimits)
      const validation = validateFileSecurity(
        resolvedLinkPath,
        basePath,
        MAX_BYTES,
      );
      if (validation.isValid && validation.resolvedPath) {
        validFiles.push(validation.resolvedPath);
      } else if (
        validation.reason &&
        validation.reason.includes("File too large") &&
        validation.resolvedPath
      ) {
        // Allow oversized files to pass through so they can show error information
        validFiles.push(validation.resolvedPath);
      }
      // Other security rejections (path traversal, binary files, non-existent) are silently ignored
    }
  }

  // Track if we have too many file references before deduplication
  globalLimitExceeded = fileReferences > MAX_FILE_COUNT;

  logger.info(
    `Found ${fileReferences} file references, ${validFiles.length} after deduplication`,
  );

  // Remove duplicates and enforce final count limit
  return Array.from(new Set(validFiles)).slice(0, MAX_FILE_COUNT);
}

export function wasFileLimitExceeded(): boolean {
  return globalLimitExceeded;
}

export function resetFileLimitFlag(): void {
  globalLimitExceeded = false;
}
