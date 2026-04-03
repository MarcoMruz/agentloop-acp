import fs from "node:fs";
import path from "node:path";

/**
 * @fileoverview Security validation utilities for file operations
 * 
 * This module provides comprehensive security validation for file access operations,
 * specifically designed to protect against malicious file references in markdown links
 * and ACP resource blocks.
 * 
 * **Security Model:**
 * - Defense in depth: Multiple validation layers
 * - Fail-secure: Reject by default, allow only verified safe operations
 * - Path traversal protection: Prevent access outside base directory
 * - Content validation: Block binary files and suspicious content
 * - Resource limits: Enforce file size and count restrictions
 * - Audit logging: Log all security rejections to stderr
 * 
 * **Validation Layers:**
 * 1. Path validation - Check for traversal attempts, suspicious patterns
 * 2. File type validation - Allow only known safe extensions
 * 3. Permission validation - Verify file exists and is readable
 * 4. Size validation - Enforce file size limits
 * 5. Content validation - Detect binary content via magic bytes
 * 
 * **Threat Protection:**
 * - Path traversal: `../../../etc/passwd` 
 * - Hidden file access: `.ssh/id_rsa`, `.env`
 * - Binary file inclusion: executables, images, archives
 * - Large file DoS: files > 100KB rejected
 * - Permission bypass: proper file access validation
 * 
 * @example
 * ```typescript
 * // Safe file validation
 * const result = validateFileSecurity("src/auth.ts", "/project/root");
 * if (result.isValid) {
 *   const content = fs.readFileSync(result.resolvedPath);
 * }
 * 
 * // Comprehensive validation with detailed results
 * const validation = validateFileSecurity("../../../etc/passwd", "/project");
 * // Returns: { isValid: false, reason: "Path traversal detected" }
 * ```
 */

// Security logging to stderr (stdout reserved for ACP protocol)
function logSecurityRejection(reason: string, filePath?: string, details?: string): void {
  const timestamp = new Date().toISOString();
  const logEntry = `[${timestamp}] SECURITY REJECTION: ${reason}${filePath ? ` - path: ${filePath}` : ''}${details ? ` - ${details}` : ''}`;
  console.error(logEntry);
}

/**
 * Comprehensive path traversal protection
 */
export function validatePath(inputPath: string, basePath: string): { isValid: boolean; resolvedPath?: string; reason?: string } {
  try {
    // Normalize and resolve the path
    const normalizedInput = path.normalize(inputPath);
    const resolvedPath = path.resolve(basePath, normalizedInput);
    const resolvedBase = path.resolve(basePath);

    // Check for path traversal attempts
    if (!resolvedPath.startsWith(resolvedBase + path.sep) && resolvedPath !== resolvedBase) {
      const reason = "Path traversal detected - attempted to access outside base directory";
      logSecurityRejection(reason, inputPath, `base: ${basePath}, resolved: ${resolvedPath}`);
      return { isValid: false, reason };
    }

    // Check for suspicious path components in the original input
    const suspiciousPatterns = [
      /\.\./,           // Double dots
      /\/\.\//,         // Current directory references
      /\0/,             // Null bytes
      /[<>:"|?*]/,      // Windows forbidden characters
    ];
    
    // Check for absolute path input (should be relative)
    if (path.isAbsolute(inputPath)) {
      const reason = "Absolute paths not allowed";
      logSecurityRejection(reason, inputPath);
      return { isValid: false, reason };
    }
    
    // Check for hidden files starting with dot
    if (normalizedInput.startsWith('.') && normalizedInput !== '.' && normalizedInput !== './') {
      const reason = "Hidden files not allowed";
      logSecurityRejection(reason, inputPath);
      return { isValid: false, reason };
    }

    for (const pattern of suspiciousPatterns) {
      if (pattern.test(normalizedInput)) {
        const reason = `Suspicious path pattern detected: ${pattern.source}`;
        logSecurityRejection(reason, inputPath);
        return { isValid: false, reason };
      }
    }

    return { isValid: true, resolvedPath };
  } catch (error) {
    const reason = `Path resolution failed: ${error instanceof Error ? error.message : String(error)}`;
    logSecurityRejection(reason, inputPath);
    return { isValid: false, reason };
  }
}

/**
 * File type validation - only allow text/code files
 */
export function validateFileType(filePath: string): { isValid: boolean; reason?: string } {
  const ext = path.extname(filePath).toLowerCase();
  
  // Allowed text file extensions
  const allowedExtensions = new Set([
    '.txt', '.md', '.json', '.yaml', '.yml', '.toml', '.ini', '.env',
    '.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs',
    '.py', '.go', '.rs', '.java', '.c', '.cpp', '.h', '.hpp',
    '.css', '.scss', '.sass', '.less',
    '.html', '.htm', '.xml', '.svg',
    '.php', '.rb', '.sh', '.bash', '.zsh', '.fish',
    '.sql', '.graphql', '.gql',
    '.vue', '.svelte', '.astro',
    '.dockerfile', '.gitignore', '.gitattributes',
    '.conf', '.config', '.properties',
    '.log', '.csv', '.tsv'
  ]);

  // Explicitly forbidden extensions (binary/executable/dangerous)
  const forbiddenExtensions = new Set([
    '.exe', '.bin', '.dll', '.so', '.dylib', '.app', '.dmg', '.pkg', '.deb', '.rpm',
    '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar', '.iso',
    '.jpg', '.jpeg', '.png', '.gif', '.bmp', '.tiff', '.webp', '.ico',
    '.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac',
    '.mp4', '.avi', '.mov', '.mkv', '.webm', '.flv',
    '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
    '.sqlite', '.db', '.mdb',
    '.class', '.jar', '.war', '.ear',
    '.o', '.obj', '.lib', '.a',
    '.key', '.pem', '.p12', '.pfx', '.crt', '.csr'
  ]);

  if (forbiddenExtensions.has(ext)) {
    const reason = `Forbidden file type: ${ext}`;
    logSecurityRejection(reason, filePath);
    return { isValid: false, reason };
  }

  if (!allowedExtensions.has(ext) && ext !== '') {
    const reason = `Unknown file type: ${ext}`;
    logSecurityRejection(reason, filePath);
    return { isValid: false, reason };
  }

  return { isValid: true };
}

/**
 * Binary content detection with enhanced security
 */
export function validateContentType(filePath: string, buffer?: Buffer): { isValid: boolean; reason?: string } {
  try {
    const content = buffer || fs.readFileSync(filePath);
    
    // Magic byte signatures for binary files
    const binarySignatures = [
      { bytes: [0x7F, 0x45, 0x4C, 0x46], name: 'ELF executable' },
      { bytes: [0x4D, 0x5A], name: 'PE/COFF executable' },
      { bytes: [0x89, 0x50, 0x4E, 0x47], name: 'PNG image' },
      { bytes: [0xFF, 0xD8, 0xFF], name: 'JPEG image' },
      { bytes: [0x47, 0x49, 0x46], name: 'GIF image' },
      { bytes: [0x50, 0x4B], name: 'ZIP/Office document' },
      { bytes: [0x25, 0x50, 0x44, 0x46], name: 'PDF document' },
      { bytes: [0xCA, 0xFE, 0xBA, 0xBE], name: 'Java class file' },
      { bytes: [0xFE, 0xED, 0xFA, 0xCE], name: 'Mach-O executable' },
      { bytes: [0xFE, 0xED, 0xFA, 0xCF], name: 'Mach-O 64-bit executable' },
    ];

    // Check magic bytes
    for (const sig of binarySignatures) {
      if (content.length >= sig.bytes.length) {
        const matches = sig.bytes.every((byte, i) => content[i] === byte);
        if (matches) {
          const reason = `Binary content detected: ${sig.name}`;
          logSecurityRejection(reason, filePath);
          return { isValid: false, reason };
        }
      }
    }

    // Check for null bytes (common in binary files)
    const sampleSize = Math.min(content.length, 2048);
    for (let i = 0; i < sampleSize; i++) {
      if (content[i] === 0) {
        const reason = "Binary content detected: null byte found";
        logSecurityRejection(reason, filePath);
        return { isValid: false, reason };
      }
    }

    // Check for excessive non-printable characters
    let nonPrintableCount = 0;
    for (let i = 0; i < sampleSize; i++) {
      const byte = content[i];
      // Allow common whitespace (tab, newline, carriage return)
      if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) {
        nonPrintableCount++;
      }
    }

    const nonPrintableRatio = nonPrintableCount / sampleSize;
    if (nonPrintableRatio > 0.1) { // More than 10% non-printable
      const reason = `High non-printable character ratio: ${Math.round(nonPrintableRatio * 100)}%`;
      logSecurityRejection(reason, filePath);
      return { isValid: false, reason };
    }

    return { isValid: true };
  } catch (error) {
    // If we can't read the file, we'll handle it later in permission validation
    return { isValid: true };
  }
}

/**
 * File size validation
 */
export function validateFileSize(filePath: string, maxSizeBytes: number = 100 * 1024): { isValid: boolean; size?: number; reason?: string } {
  try {
    const stats = fs.statSync(filePath);
    
    if (!stats.isFile()) {
      const reason = "Not a regular file";
      logSecurityRejection(reason, filePath);
      return { isValid: false, reason };
    }

    if (stats.size > maxSizeBytes) {
      const reason = `File too large: ${Math.round(stats.size / 1024)}KB > ${maxSizeBytes / 1024}KB limit`;
      logSecurityRejection(reason, filePath);
      return { isValid: false, reason };
    }

    return { isValid: true, size: stats.size };
  } catch (error) {
    // Let permission validation handle this
    return { isValid: true };
  }
}

/**
 * Permission validation with graceful error handling
 */
export function validatePermissions(filePath: string): { isValid: boolean; reason?: string; errorType?: string } {
  try {
    // Test if file exists and is readable
    fs.accessSync(filePath, fs.constants.F_OK | fs.constants.R_OK);
    return { isValid: true };
  } catch (error) {
    let reason: string;
    let errorType: string = 'unknown';

    if (error instanceof Error) {
      if ('code' in error) {
        switch (error.code) {
          case 'ENOENT':
            reason = "File not found";
            errorType = 'not_found';
            break;
          case 'EACCES':
            reason = "Permission denied";
            errorType = 'permission_denied';
            break;
          case 'EPERM':
            reason = "Operation not permitted";
            errorType = 'permission_denied';
            break;
          case 'EISDIR':
            reason = "Is a directory";
            errorType = 'invalid_type';
            break;
          default:
            reason = `Access error: ${error.message}`;
            errorType = 'access_error';
        }
      } else {
        reason = error.message;
      }
    } else {
      reason = String(error);
    }

    logSecurityRejection("File access failed", filePath, reason);
    return { isValid: false, reason, errorType };
  }
}

/**
 * Comprehensive file security validation for markdown file links and ACP resources.
 * 
 * Performs multi-layered security validation on file paths to prevent malicious
 * access attempts when processing markdown links like `[file](path/to/file.ts)`.
 * 
 * **Validation Sequence:**
 * 1. **Path Security** - Check for traversal attempts, normalize paths
 * 2. **File Permissions** - Verify file exists and is readable  
 * 3. **File Type** - Ensure only allowed text/code extensions
 * 4. **File Size** - Enforce size limits to prevent DoS
 * 5. **Content Analysis** - Detect and block binary content
 * 
 * **Security Features:**
 * - Path traversal protection (`../` blocked)
 * - Hidden file blocking (`.` prefixed files)
 * - Binary file detection via magic bytes
 * - Suspicious pattern detection (null bytes, excessive non-printable chars)
 * - Comprehensive error logging for security audit
 * 
 * @param inputPath - User-provided file path (relative path expected)
 * @param basePath - Base directory to resolve relative paths against
 * @param maxSizeBytes - Maximum allowed file size (default 100KB)
 * @returns Validation result with security details and resolved path if valid
 * 
 * @example
 * ```typescript
 * // Valid file reference
 * const result = validateFileSecurity("src/auth.ts", "/project/root");
 * // Returns: { isValid: true, resolvedPath: "/project/root/src/auth.ts", ... }
 * 
 * // Security violation
 * const result2 = validateFileSecurity("../../../etc/passwd", "/project/root");
 * // Returns: { isValid: false, reason: "Path traversal detected", ... }
 * 
 * // Binary file blocked
 * const result3 = validateFileSecurity("image.png", "/project/root");
 * // Returns: { isValid: false, reason: "Forbidden file type: .png", ... }
 * ```
 */
export function validateFileSecurity(inputPath: string, basePath: string, maxSizeBytes: number = 100 * 1024): {
  isValid: boolean;
  resolvedPath?: string;
  reason?: string;
  details?: {
    pathValid: boolean;
    typeValid: boolean;
    contentValid: boolean;
    sizeValid: boolean;
    permissionsValid: boolean;
  }
} {
  // Step 1: Path validation
  const pathValidation = validatePath(inputPath, basePath);
  if (!pathValidation.isValid) {
    return {
      isValid: false,
      reason: pathValidation.reason,
      details: {
        pathValid: false,
        typeValid: false,
        contentValid: false,
        sizeValid: false,
        permissionsValid: false
      }
    };
  }

  const resolvedPath = pathValidation.resolvedPath!;

  // Step 2: Permission validation
  const permissionValidation = validatePermissions(resolvedPath);
  
  // Step 3: File type validation
  const typeValidation = validateFileType(resolvedPath);
  
  // Step 4: Size validation
  const sizeValidation = validateFileSize(resolvedPath, maxSizeBytes);
  
  // Step 5: Content validation
  const contentValidation = validateContentType(resolvedPath);

  const details = {
    pathValid: pathValidation.isValid,
    typeValid: typeValidation.isValid,
    contentValid: contentValidation.isValid,
    sizeValid: sizeValidation.isValid,
    permissionsValid: permissionValidation.isValid
  };

  // Return first failure
  if (!permissionValidation.isValid) {
    return { isValid: false, resolvedPath, reason: permissionValidation.reason, details };
  }
  if (!typeValidation.isValid) {
    return { isValid: false, resolvedPath, reason: typeValidation.reason, details };
  }
  if (!sizeValidation.isValid) {
    return { isValid: false, resolvedPath, reason: sizeValidation.reason, details };
  }
  if (!contentValidation.isValid) {
    return { isValid: false, resolvedPath, reason: contentValidation.reason, details };
  }

  return { isValid: true, resolvedPath, details };
}

/**
 * Safe file reading with comprehensive security validation
 */
export function safeReadFile(inputPath: string, basePath: string, maxSizeBytes: number = 100 * 1024): {
  success: boolean;
  content?: string;
  error?: string;
  metadata?: {
    size: number;
    mimeType: string;
    encoding: string;
  }
} {
  const validation = validateFileSecurity(inputPath, basePath, maxSizeBytes);
  
  if (!validation.isValid) {
    return {
      success: false,
      error: validation.reason || "Security validation failed"
    };
  }

  try {
    const resolvedPath = validation.resolvedPath!;
    const buffer = fs.readFileSync(resolvedPath);
    const content = buffer.toString('utf-8');
    const stats = fs.statSync(resolvedPath);
    
    // Detect MIME type
    const ext = path.extname(resolvedPath).toLowerCase();
    const mimeTypes: Record<string, string> = {
      '.js': 'application/javascript',
      '.ts': 'application/typescript',
      '.jsx': 'application/javascript',
      '.tsx': 'application/typescript',
      '.json': 'application/json',
      '.md': 'text/markdown',
      '.txt': 'text/plain',
      '.yaml': 'application/x-yaml',
      '.yml': 'application/x-yaml',
      '.py': 'text/x-python',
      '.go': 'text/x-go',
      '.rs': 'text/x-rust',
      '.java': 'text/x-java',
      '.c': 'text/x-c',
      '.cpp': 'text/x-c++',
      '.h': 'text/x-c',
      '.css': 'text/css',
      '.html': 'text/html',
      '.xml': 'application/xml',
      '.sql': 'application/sql',
      '.sh': 'application/x-sh'
    };

    return {
      success: true,
      content,
      metadata: {
        size: stats.size,
        mimeType: mimeTypes[ext] || 'text/plain',
        encoding: 'utf-8'
      }
    };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logSecurityRejection("File read failed", validation.resolvedPath, reason);
    return {
      success: false,
      error: `Failed to read file: ${reason}`
    };
  }
}