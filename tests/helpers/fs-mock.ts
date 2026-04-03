import { vi } from "vitest";
import type { Stats } from "node:fs";

/**
 * Mock file system setup for testing without real file dependencies
 */

export interface MockFile {
  content: string;
  isDirectory?: boolean;
  stats?: Partial<Stats>;
  encoding?: BufferEncoding;
}

export interface MockFileSystem {
  [path: string]: MockFile;
}

/**
 * Create a mock file system setup for testing
 */
export function createMockFileSystem(files: MockFileSystem) {
  const mockFs = {
    existsSync: vi.fn((filePath: string) => {
      const normalizedPath = filePath.replace(/\\/g, '/');
      return Object.keys(files).some(key => 
        normalizedPath.endsWith(key) || normalizedPath.includes(key)
      );
    }),
    
    readFileSync: vi.fn((filePath: string, encoding?: BufferEncoding) => {
      const normalizedPath = filePath.replace(/\\/g, '/');
      const file = Object.entries(files).find(([key]) => 
        normalizedPath.endsWith(key) || normalizedPath.includes(key)
      )?.[1];
      
      if (!file) {
        const error = new Error(`ENOENT: no such file or directory, open '${filePath}'`);
        (error as any).code = 'ENOENT';
        (error as any).errno = -2;
        (error as any).path = filePath;
        throw error;
      }
      
      if (file.isDirectory) {
        const error = new Error(`EISDIR: illegal operation on a directory, read`);
        (error as any).code = 'EISDIR';
        (error as any).errno = -21;
        (error as any).path = filePath;
        throw error;
      }
      
      if (encoding === 'utf-8' || encoding === 'utf8') {
        return file.content;
      } else if (encoding === undefined) {
        // No encoding specified - return Buffer (as real fs.readFileSync does)
        return Buffer.from(file.content, file.encoding || 'utf-8');
      } else {
        return Buffer.from(file.content, file.encoding || 'utf-8');
      }
    }),
    
    statSync: vi.fn((filePath: string): Stats => {
      const normalizedPath = filePath.replace(/\\/g, '/');
      const file = Object.entries(files).find(([key]) => 
        normalizedPath.endsWith(key) || normalizedPath.includes(key)
      )?.[1];
      
      if (!file) {
        const error = new Error(`ENOENT: no such file or directory, stat '${filePath}'`);
        (error as any).code = 'ENOENT';
        (error as any).errno = -2;
        (error as any).path = filePath;
        throw error;
      }
      
      const defaultStats = {
        isFile: () => !file.isDirectory,
        isDirectory: () => !!file.isDirectory,
        isSymbolicLink: () => false,
        size: Buffer.byteLength(file.content, 'utf8'),
        mode: 0o644,
        mtime: new Date(),
        ctime: new Date(),
        atime: new Date(),
        birthtime: new Date(),
        ...file.stats
      };
      
      return defaultStats as Stats;
    }),
    
    accessSync: vi.fn((filePath: string) => {
      if (!mockFs.existsSync(filePath)) {
        const error = new Error(`ENOENT: no such file or directory, access '${filePath}'`);
        (error as any).code = 'ENOENT';
        (error as any).errno = -2;
        (error as any).path = filePath;
        throw error;
      }
    }),

    mkdtempSync: vi.fn((prefix: string) => {
      return `${prefix}mock-test-dir`;
    }),

    writeFileSync: vi.fn(),
    mkdirSync: vi.fn(),
    rmSync: vi.fn(),
    unlinkSync: vi.fn(),
    chmodSync: vi.fn(),
    symlinkSync: vi.fn()
  };

  return mockFs;
}

/**
 * Create binary file content for testing
 */
export function createBinaryContent(magicBytes: number[]): Buffer {
  return Buffer.from(magicBytes);
}

/**
 * Common test file fixtures
 */
export const TEST_FILES: MockFileSystem = {
  // Text files
  'test.txt': { content: 'Plain text file content' },
  'small.js': { content: "console.log('small file');" },
  'medium.ts': { content: '// Medium file\n'.repeat(50) },
  'large.py': { content: '# Large file\n'.repeat(2000) }, // Over line limit
  'huge.txt': { content: 'x'.repeat(200 * 1024) }, // Over size limit
  'empty.txt': { content: '' },
  'unicode.txt': { content: '🌟 Unicode content with émojis and açcénts' },
  
  // Configuration files
  'data.json': { content: '{"test": true}' },
  'config.yaml': { content: 'test: value' },
  'README.md': { content: '# Test Project' },
  'style.css': { content: '.test { color: red; }' },
  'script.sh': { content: '#!/bin/bash\necho test' },
  
  // Nested files
  'src/main.rs': { content: 'fn main() { println!("Hello"); }' },
  'src/utils/helper.js': { content: 'export function help() {}' },
  
  // Binary files (mock representations)
  'binary.exe': { 
    content: Buffer.from([0x4D, 0x5A, 0x90, 0x00]).toString('binary'),
    encoding: 'binary' as BufferEncoding
  },
  'binary.bin': { 
    content: Buffer.from([0x7F, 0x45, 0x4C, 0x46, 0x00]).toString('binary'),
    encoding: 'binary' as BufferEncoding
  },
  
  // Files with special content
  'nullbytes.txt': { content: 'text\x00with\x00nulls' },
  'nonprintable.txt': { content: 'text' + '\x01'.repeat(100) },
  
  // Directory
  'subdir': { content: '', isDirectory: true }
};