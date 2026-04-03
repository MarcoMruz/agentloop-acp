import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { AgentLoopClient } from "./agentloop-client.js";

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
  const dir = historyDir();
  fs.mkdirSync(dir, { recursive: true });
  const filePath = historyFilePath(sessionId);
  const tmpPath = filePath + ".tmp";
  const data: PersistedSession = { session_id: sessionId, cwd, history };
  fs.writeFileSync(tmpPath, JSON.stringify(data));
  fs.renameSync(tmpPath, filePath);
}

/** Load persisted session history from disk. Returns null if not found. */
export function loadSessionHistory(sessionId: string): PersistedSession | null {
  const filePath = historyFilePath(sessionId);
  if (!fs.existsSync(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    return JSON.parse(raw) as PersistedSession;
  } catch {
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
  if (history.length <= 1) {
    return history[history.length - 1]?.content ?? "";
  }

  const MAX_CHARS = 40_000;
  let start = history.length;
  let charCount = 0;

  for (let i = history.length - 1; i >= 0; i--) {
    const msg = history[i];
    const msgChars = msg.role.length + msg.content.length + 6;
    if (charCount + msgChars > MAX_CHARS && history.length - start >= 2) break;
    charCount += msgChars;
    start = i;
  }

  const truncated = start > 0;
  const slice = history.slice(start);

  let buf = "<conversation_history>\n";
  if (truncated) {
    buf += "[Note: older conversation history has been truncated for context length]\n";
  }
  for (const msg of slice) {
    buf += `[${msg.role}]: ${msg.content}\n`;
  }
  buf += "</conversation_history>\n\n";
  buf += "Please continue the conversation above. Respond to the last [user] message.";
  return buf;
}
