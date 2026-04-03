import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { validatePath } from "./security.js";
import type { AgentLoopClient } from "./agentloop-client.js";
import { logger } from "./logger.js";

export interface Message {
  role: string;
  content: string;
}

export interface PersistedSession {
  session_id: string;
  cwd: string;
  history: Message[];
}

export interface SessionState {
  cwd: string;
  agentLoopSessionId: string | null;
  history: Message[];
  /** Reference to active client for cancel support */
  activeClient?: AgentLoopClient;
}

function historyDir(): string {
  return path.join(os.homedir(), ".local/share/agentloop/acp-sessions");
}

function historyFilePath(sessionId: string): string {
  return path.join(historyDir(), `${sessionId}.json`);
}

/** Atomically persist session history (write .tmp, then rename). */
export function persistSession(sessionId: string, cwd: string, history: Message[]): void {
  logger.debug("Starting session persistence", { 
    sessionId, 
    cwd, 
    historyLength: history.length,
    totalMessageChars: history.reduce((sum, msg) => sum + msg.content.length, 0)
  });

  // Validate sessionId for path traversal attacks
  const sanitizedSessionId = sessionId.replace(/[^a-zA-Z0-9\-_]/g, '_');
  if (sanitizedSessionId !== sessionId) {
    logger.error("SECURITY REJECTION: Invalid session ID characters", undefined, { 
      original: sessionId, 
      sanitized: sanitizedSessionId 
    });
    throw new Error("Invalid session ID: contains unsafe characters");
  }

  // Validate that the resolved path is within our expected directory
  const dir = historyDir();
  const expectedFilePath = path.join(dir, `${sanitizedSessionId}.json`);
  const validation = validatePath(`${sanitizedSessionId}.json`, dir);
  
  if (!validation.isValid) {
    logger.error("SECURITY REJECTION: Session file path validation failed", undefined, { 
      reason: validation.reason,
      sessionId: sanitizedSessionId,
      expectedPath: expectedFilePath
    });
    throw new Error(`Session persistence failed: ${validation.reason}`);
  }

  const persistStart = Date.now();
  try {
    logger.debug("Creating session history directory", { dir });
    fs.mkdirSync(dir, { recursive: true });
    
    const filePath = expectedFilePath;
    const tmpPath = filePath + ".tmp";
    const data: PersistedSession = { session_id: sessionId, cwd, history };
    const jsonData = JSON.stringify(data);
    
    logger.debug("Writing session data to temp file", { 
      sessionId, 
      tmpPath, 
      jsonDataSize: jsonData.length 
    });
    
    fs.writeFileSync(tmpPath, jsonData);
    
    logger.debug("Atomically renaming temp file to final location", { 
      sessionId, 
      from: tmpPath, 
      to: filePath 
    });
    
    fs.renameSync(tmpPath, filePath);
    
    const persistDuration = Date.now() - persistStart;
    logger.debug("Session persisted successfully", { 
      sessionId, 
      historyLength: history.length, 
      filePath,
      jsonDataSize: jsonData.length,
      persistDurationMs: persistDuration
    });
  } catch (error) {
    const persistDuration = Date.now() - persistStart;
    const reason = error instanceof Error ? error.message : String(error);
    
    logger.error("Session persistence failed", error instanceof Error ? error : undefined, { 
      sessionId, 
      reason,
      filePath: expectedFilePath,
      persistDurationMs: persistDuration,
      errorCode: (error as any)?.code
    });
    
    throw new Error(`Failed to persist session: ${reason}`);
  }
}

/** Load persisted session history from disk. Returns null if not found. */
export function loadSessionHistory(sessionId: string): PersistedSession | null {
  logger.debug("Starting session history load", { sessionId });

  // Validate sessionId for path traversal attacks
  const sanitizedSessionId = sessionId.replace(/[^a-zA-Z0-9\-_]/g, '_');
  if (sanitizedSessionId !== sessionId) {
    logger.error("SECURITY REJECTION: Invalid session ID characters in load", undefined, { 
      original: sessionId, 
      sanitized: sanitizedSessionId 
    });
    return null;
  }

  // Validate that the resolved path is within our expected directory
  const dir = historyDir();
  const validation = validatePath(`${sanitizedSessionId}.json`, dir);
  
  if (!validation.isValid) {
    logger.error("SECURITY REJECTION: Session file path validation failed in load", undefined, { 
      reason: validation.reason,
      sessionId: sanitizedSessionId
    });
    return null;
  }

  const filePath = validation.resolvedPath!;
  const loadStart = Date.now();
  
  try {
    logger.debug("Checking if session file exists", { filePath });
    
    if (!fs.existsSync(filePath)) {
      logger.debug("Session file does not exist", { sessionId, filePath });
      return null;
    }
    
    // Additional check: ensure it's a regular file
    logger.debug("Verifying file stats", { filePath });
    const stats = fs.statSync(filePath);
    
    if (!stats.isFile()) {
      logger.error("SECURITY REJECTION: Session path is not a file", undefined, { 
        filePath,
        sessionId: sanitizedSessionId,
        isDirectory: stats.isDirectory(),
        isSymbolicLink: stats.isSymbolicLink()
      });
      return null;
    }
    
    logger.debug("Reading session file", { 
      filePath, 
      fileSize: stats.size,
      modifiedTime: stats.mtime
    });
    
    const raw = fs.readFileSync(filePath, "utf-8");
    
    logger.debug("Parsing session JSON", { 
      sessionId, 
      rawDataLength: raw.length 
    });
    
    const result = JSON.parse(raw) as PersistedSession;
    
    // Validate the loaded data structure
    if (!result.session_id || !Array.isArray(result.history)) {
      logger.error("Invalid session data structure", undefined, {
        sessionId,
        filePath,
        hasSessionId: !!result.session_id,
        hasHistory: Array.isArray(result.history),
        resultKeys: Object.keys(result)
      });
      return null;
    }
    
    const loadDuration = Date.now() - loadStart;
    logger.debug("Session loaded successfully", { 
      sessionId, 
      historyLength: result.history.length,
      cwd: result.cwd,
      persistedSessionId: result.session_id,
      sessionIdMatches: result.session_id === sessionId,
      loadDurationMs: loadDuration
    });
    
    return result;
  } catch (error) {
    const loadDuration = Date.now() - loadStart;
    const reason = error instanceof Error ? error.message : String(error);
    
    logger.error("Session loading failed", error instanceof Error ? error : undefined, { 
      sessionId,
      reason,
      filePath,
      loadDurationMs: loadDuration,
      errorCode: (error as any)?.code
    });
    
    return null;
  }
}

/**
 * Build a conversation prompt from history.
 *
 * - Single message (first turn): return bare text, no wrapping.
 * - Multiple messages: wrap in <conversation_history> XML tags.
 * - Truncate to ~40,000 chars, keeping at least the last 2 turns.
 */
export function buildConversationPrompt(history: Message[]): string {
  logger.debug("Building conversation prompt", { 
    historyLength: history.length,
    totalHistoryChars: history.reduce((sum, msg) => sum + msg.content.length, 0)
  });

  if (history.length <= 1) {
    const content = history[history.length - 1]?.content ?? "";
    logger.debug("Single message prompt", { 
      contentLength: content.length,
      role: history[history.length - 1]?.role
    });
    return content;
  }

  const MAX_CHARS = 40_000;
  let start = history.length;
  let charCount = 0;

  logger.debug("Calculating truncation for multi-message prompt", { MAX_CHARS });

  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    const msgChars = msg.role.length + msg.content.length + 6; // role + ": " + content + "\n"
    
    if (charCount + msgChars > MAX_CHARS && history.length - start >= 2) {
      logger.debug("Truncation point reached", { 
        messageIndex: i,
        charCountBeforeMessage: charCount,
        messageChars: msgChars,
        messagesKept: history.length - start
      });
      break;
    }
    
    charCount += msgChars;
    start = i;
  }

  const truncated = start > 0;
  const slice = history.slice(start);

  logger.debug("Prompt truncation results", {
    originalLength: history.length,
    sliceLength: slice.length,
    truncated,
    messagesDropped: start,
    estimatedCharCount: charCount
  });

  let buf = "<conversation_history>\n";
  if (truncated) {
    buf += "[Note: older conversation history has been truncated for context length]\n";
  }
  
  for (const msg of slice) {
    buf += `[${msg.role}]: ${msg.content}\n`;
  }
  
  buf += "</conversation_history>\n\n";
  buf += "Please continue the conversation above. Respond to the last [user] message.";
  
  logger.debug("Conversation prompt built", {
    finalLength: buf.length,
    includesTruncationNote: truncated,
    messagesIncluded: slice.length
  });
  
  return buf;
}
