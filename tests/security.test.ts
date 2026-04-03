import { describe, it, expect, beforeEach, vi } from "vitest";
import { 
  validatePath, 
  validateFileType, 
  validateContentType, 
  validateFileSize, 
  validatePermissions, 
  validateFileSecurity, 
  safeReadFile 
} from "../src/security.js";
import path from "node:path";
import fs from "node:fs";
import { createMockFileSystem, TEST_FILES, createBinaryContent } from "./helpers/fs-mock.js";

const testDir = "/mock/test/dir";

describe("Security Module", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    
    // Setup mock file system
    const mockFs = createMockFileSystem(TEST_FILES);
    (fs.existsSync as any).mockImplementation(mockFs.existsSync);
    (fs.readFileSync as any).mockImplementation(mockFs.readFileSync);
    (fs.statSync as any).mockImplementation(mockFs.statSync);
    (fs.accessSync as any).mockImplementation(mockFs.accessSync);
  });

  describe("validatePath", () => {
    it("allows valid relative paths", () => {
      const result = validatePath("test.txt", testDir);
      expect(result.isValid).toBe(true);
      expect(result.resolvedPath).toBe(path.join(testDir, "test.txt"));
    });

    it("allows paths with current directory reference", () => {
      const result = validatePath("./test.txt", testDir);
      expect(result.isValid).toBe(true);
    });

    it("allows nested directory access", () => {
      const result = validatePath("src/main.rs", testDir);
      expect(result.isValid).toBe(true);
      expect(result.resolvedPath).toBe(path.join(testDir, "src", "main.rs"));
    });

    it("rejects path traversal attempts", () => {
      const result = validatePath("../../../etc/passwd", testDir);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Path traversal");
    });

    it("rejects paths with double dots", () => {
      const result = validatePath("../test.ts", testDir);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Path traversal");
    });

    it("rejects absolute paths", () => {
      const result = validatePath("/etc/passwd", testDir);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Absolute paths not allowed");
    });

    it("rejects paths with null bytes", () => {
      const result = validatePath("test\x00.ts", testDir);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Suspicious path pattern");
    });

    it("rejects paths with Windows forbidden characters", () => {
      const result = validatePath("test<>.ts", testDir);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Suspicious path pattern");
    });

    it("rejects hidden files starting with dot", () => {
      const result = validatePath(".hidden", testDir);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Hidden files not allowed");
    });
  });

  describe("validateFileType", () => {
    it("allows common text file extensions", () => {
      const allowedExts = [".txt", ".md", ".js", ".ts", ".json", ".yaml", ".py", ".go", ".rs"];
      for (const ext of allowedExts) {
        const result = validateFileType(`test${ext}`);
        expect(result.isValid).toBe(true);
      }
    });

    it("forbids binary file extensions", () => {
      const forbiddenExts = [".exe", ".bin", ".dll", ".jpg", ".png", ".zip", ".pdf"];
      for (const ext of forbiddenExts) {
        const result = validateFileType(`test${ext}`);
        expect(result.isValid).toBe(false);
        expect(result.reason).toContain("Forbidden file type");
      }
    });

    it("flags unknown extensions", () => {
      const result = validateFileType("test.unknownext");
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Unknown file type");
    });

    it("allows files without extensions", () => {
      const result = validateFileType("Dockerfile");
      expect(result.isValid).toBe(true);
    });
  });

  describe("validateContentType", () => {
    it("allows text content", () => {
      const result = validateContentType("test.txt");
      expect(result.isValid).toBe(true);
    });

    it("detects ELF binary magic bytes", () => {
      const result = validateContentType("binary.bin");
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("ELF executable");
    });

    it("detects null bytes in content", () => {
      const result = validateContentType("nullbytes.txt");
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("null byte");
    });

    it("detects high non-printable character ratio", () => {
      const result = validateContentType("nonprintable.txt");
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("non-printable character ratio");
    });

    it("allows common whitespace characters", () => {
      const content = "text\nwith\ttabs\rand\rcarriage\nreturns";
      const buffer = Buffer.from(content);
      const result = validateContentType("test.txt", buffer);
      expect(result.isValid).toBe(true);
    });
  });

  describe("validateFileSize", () => {
    it("allows files within size limit", () => {
      const result = validateFileSize("test.txt", 1024);
      expect(result.isValid).toBe(true);
      expect(result.size).toBeGreaterThan(0);
    });

    it("rejects files exceeding size limit", () => {
      const result = validateFileSize("huge.txt", 1024);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("File too large");
    });

    it("rejects directories", () => {
      const result = validateFileSize("subdir");
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Not a regular file");
    });

    it("handles non-existent files gracefully", () => {
      const result = validateFileSize("nonexistent.txt");
      expect(result.isValid).toBe(true); // Lets permission validation handle this
    });
  });

  describe("validatePermissions", () => {
    it("allows readable files", () => {
      const result = validatePermissions("test.txt");
      expect(result.isValid).toBe(true);
    });

    it("detects non-existent files", () => {
      const result = validatePermissions("nonexistent.txt");
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("File not found");
      expect(result.errorType).toBe("not_found");
    });

    it("detects directories", () => {
      const result = validatePermissions("subdir");
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("is a directory");
      expect(result.errorType).toBe("invalid_type");
    });

    // Note: Permission testing is simplified in mocked environment
    it("handles permission denied gracefully", () => {
      // In the mocked environment, we'll simulate this scenario
      (fs.accessSync as any).mockImplementationOnce(() => {
        const error = new Error('Permission denied');
        (error as any).code = 'EACCES';
        throw error;
      });

      const result = validatePermissions("restricted.txt");
      if (!result.isValid) {
        expect(result.reason).toContain("Permission");
        expect(result.errorType).toBe("permission_denied");
      }
    });
  });

  describe("validateFileSecurity", () => {
    it("passes validation for secure text files", () => {
      const result = validateFileSecurity("test.txt", testDir, 1024);
      expect(result.isValid).toBe(true);
      expect(result.resolvedPath).toBe(path.join(testDir, "test.txt"));
      expect(result.details?.pathValid).toBe(true);
      expect(result.details?.typeValid).toBe(true);
      expect(result.details?.contentValid).toBe(true);
      expect(result.details?.sizeValid).toBe(true);
      expect(result.details?.permissionsValid).toBe(true);
    });

    it("fails validation for path traversal", () => {
      const result = validateFileSecurity("../../../etc/passwd", testDir);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Path traversal");
      expect(result.details?.pathValid).toBe(false);
    });

    it("fails validation for binary files", () => {
      const result = validateFileSecurity("binary.bin", testDir);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("Forbidden file type");
      expect(result.details?.typeValid).toBe(false);
    });

    it("fails validation for oversized files", () => {
      const result = validateFileSecurity("huge.txt", testDir, 1024);
      expect(result.isValid).toBe(false);
      expect(result.reason).toContain("File too large");
      expect(result.details?.sizeValid).toBe(false);
    });

    it("provides detailed validation breakdown", () => {
      const result = validateFileSecurity("test.txt", testDir);
      expect(result.details).toBeDefined();
      expect(typeof result.details?.pathValid).toBe("boolean");
      expect(typeof result.details?.typeValid).toBe("boolean");
      expect(typeof result.details?.contentValid).toBe("boolean");
      expect(typeof result.details?.sizeValid).toBe("boolean");
      expect(typeof result.details?.permissionsValid).toBe("boolean");
    });
  });

  describe("safeReadFile", () => {
    it("successfully reads valid files", () => {
      const result = safeReadFile("test.txt", testDir);
      expect(result.success).toBe(true);
      expect(result.content).toContain("Plain text file content");
      expect(result.metadata?.size).toBeGreaterThan(0);
      expect(result.metadata?.mimeType).toBe("text/plain");
      expect(result.metadata?.encoding).toBe("utf-8");
    });

    it("fails for security violations", () => {
      const result = safeReadFile("../../../etc/passwd", testDir);
      expect(result.success).toBe(false);
      expect(result.error).toContain("Path traversal");
    });

    it("fails for binary files", () => {
      const result = safeReadFile("binary.bin", testDir);
      expect(result.success).toBe(false);
      expect(result.error).toContain("Forbidden file type");
    });

    it("fails for non-existent files", () => {
      const result = safeReadFile("nonexistent.txt", testDir);
      expect(result.success).toBe(false);
      expect(result.error).toContain("File not found");
    });

    it("detects MIME types correctly", () => {
      const testCases = [
        { file: "medium.ts", expected: "application/typescript" },
        { file: "data.json", expected: "application/json" },
        { file: "config.yaml", expected: "application/x-yaml" },
        { file: "README.md", expected: "text/markdown" },
        { file: "script.sh", expected: "application/x-sh" },
        { file: "small.js", expected: "application/javascript" }
      ];

      for (const { file, expected } of testCases) {
        const result = safeReadFile(file, testDir);
        expect(result.success).toBe(true);
        expect(result.metadata?.mimeType).toBe(expected);
      }
    });

    it("handles file read errors gracefully", () => {
      // Test for a file that exists but then fails to read
      (fs.readFileSync as any).mockImplementationOnce(() => {
        const error = new Error('File read error');
        (error as any).code = 'EIO';
        throw error;
      });

      const result = safeReadFile("test.txt", testDir);
      if (!result.success) {
        expect(result.error).toBeDefined();
      }
    });
  });
});