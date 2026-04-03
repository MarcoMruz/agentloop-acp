import net from "node:net";
import readline from "node:readline";
import { EventEmitter } from "node:events";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { parse as parseYaml } from "yaml";

export interface AgentLoopConfig {
  socketPath: string;
  requestTimeout: number; // ms
}

export function loadConfig(socketPathOverride?: string): AgentLoopConfig {
  const home = os.homedir();
  const defaults: AgentLoopConfig = {
    socketPath: path.join(home, ".local/share/agentloop/agentloop.sock"),
    requestTimeout: 30_000,
  };

  // Try loading from ~/.config/agentloop/agentloop.yaml
  const configPath = path.join(home, ".config/agentloop/agentloop.yaml");
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, "utf-8");
      const parsed = parseYaml(raw) as Record<string, unknown> | null;
      const server = parsed?.["server"] as Record<string, unknown> | undefined;
      if (server?.["socket_path"] && typeof server["socket_path"] === "string") {
        let sp = server["socket_path"];
        if (sp.startsWith("~/")) sp = path.join(home, sp.slice(2));
        defaults.socketPath = sp;
      }
    } catch { /* use defaults */ }
  }

  if (socketPathOverride) {
    let sp = socketPathOverride;
    if (sp.startsWith("~/")) sp = path.join(home, sp.slice(2));
    defaults.socketPath = sp;
  }

  return defaults;
}

// Events emitted by AgentLoop server
export interface AgentEvent {
  type: "text" | "tool_use" | "tool_result" | "hitl_request" | "hitl_auto_approved" | "done" | "error" | "session_saved";
  sessionId: string;
  // text
  content?: string;
  // tool_use
  toolName?: string;
  input?: unknown;
  // tool_result
  output?: string;
  success?: boolean;
  // hitl_request
  requestId?: string;
  details?: string;
  options?: string[];
  command?: string;
  workDir?: string;
  rule?: string;
  method?: string;
  toolCategory?: string;
  filePath?: string;
  riskLevel?: string;
  reason?: string;
  // done
  finalOutput?: string;
  stats?: TaskStats;
  // error
  message?: string;
}

export interface TaskStats {
  duration_ms: number;
  tool_calls: number;
  tokens_used?: number;
  hitl_requests: number;
}

export type HITLDecision = "approve" | "deny" | "abort";

export class AgentLoopClient extends EventEmitter {
  private config: AgentLoopConfig;
  private socket: net.Socket | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private pendingRequests = new Map<number, {
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  constructor(config: AgentLoopConfig) {
    super();
    this.config = config;
  }

  async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket = net.createConnection(this.config.socketPath, () => resolve());
      this.socket.on("error", reject);
      this.rl = readline.createInterface({ input: this.socket });
      this.rl.on("line", (line) => this.handleLine(line));
      this.rl.on("close", () => this.emit("close"));
    });
  }

  async close(): Promise<void> {
    this.rl?.close();
    this.socket?.destroy();
    this.socket = null;
  }

  async startTask(userId: string, text: string, workDir: string | undefined, source: string): Promise<string> {
    const result = await this.sendRequest("task.start", {
      userId, text, workDir, source,
    }) as { sessionId: string };
    return result.sessionId;
  }

  async abortTask(sessionId: string): Promise<void> {
    await this.sendRequest("task.abort", { sessionId });
  }

  async respondHitl(sessionId: string, requestId: string, decision: HITLDecision): Promise<void> {
    await this.sendRequest("hitl.respond", { sessionId, requestId, decision });
  }

  async healthCheck(): Promise<unknown> {
    return this.sendRequest("health.check", {});
  }

  private async sendRequest(method: string, params: unknown): Promise<unknown> {
    if (!this.socket) throw new Error("Not connected");
    const id = this.nextId++;
    const msg = JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n";

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(new Error(`Request ${method} timed out`));
      }, this.config.requestTimeout);

      this.pendingRequests.set(id, { resolve, reject, timer });
      this.socket!.write(msg);
    });
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let json: Record<string, unknown>;
    try { json = JSON.parse(trimmed) as Record<string, unknown>; } catch { return; }

    // Response (has id, no method)
    if (json["id"] != null && !json["method"]) {
      const id = json["id"] as number;
      const pending = this.pendingRequests.get(id);
      if (pending) {
        this.pendingRequests.delete(id);
        clearTimeout(pending.timer);
        if (json["error"]) {
          const err = json["error"] as Record<string, unknown>;
          pending.reject(new Error((err["message"] as string) || "RPC error"));
        } else {
          pending.resolve(json["result"] ?? null);
        }
      }
      return;
    }

    // Notification (event from server — no id, has method)
    if (json["method"]) {
      const event = this.parseEvent(json["method"] as string, (json["params"] as Record<string, unknown>) || {});
      if (event) this.emit("event", event);
    }
  }

  private parseEvent(method: string, params: Record<string, unknown>): AgentEvent | null {
    const sid = (params["sessionId"] as string) || "";
    switch (method) {
      case "event.text":
        return { type: "text", sessionId: sid, content: (params["content"] as string) || "" };
      case "event.tool_use":
        return { type: "tool_use", sessionId: sid, toolName: (params["toolName"] as string) || "", input: params["input"] };
      case "event.tool_result":
        return {
          type: "tool_result", sessionId: sid,
          toolName: (params["toolName"] as string) || "",
          output: (params["output"] as string) || "",
          success: !!params["success"],
        };
      case "event.hitl_request":
        return {
          type: "hitl_request", sessionId: sid,
          requestId: (params["requestId"] as string) || "",
          toolName: (params["toolName"] as string) || "",
          details: (params["details"] as string) || "",
          options: Array.isArray(params["options"])
            ? (params["options"] as unknown[]).filter((o): o is string => typeof o === "string")
            : [],
          command: params["command"] as string | undefined,
          workDir: params["workDir"] as string | undefined,
          rule: params["rule"] as string | undefined,
          method: params["method"] as string | undefined,
          toolCategory: params["toolCategory"] as string | undefined,
          filePath: params["filePath"] as string | undefined,
          riskLevel: params["riskLevel"] as string | undefined,
          reason: params["reason"] as string | undefined,
        };
      case "event.hitl_auto_approved":
        return {
          type: "hitl_auto_approved", sessionId: sid,
          requestId: (params["requestId"] as string) || "",
          toolName: (params["toolName"] as string) || "",
          riskLevel: (params["riskLevel"] as string) || "",
          command: (params["command"] as string) || "",
          rule: (params["rule"] as string) || "",
        };
      case "event.done":
        return {
          type: "done", sessionId: sid,
          finalOutput: (params["output"] as string) || "",
          stats: (params["stats"] as TaskStats) || { duration_ms: 0, tool_calls: 0, hitl_requests: 0 },
        };
      case "event.error":
        return { type: "error", sessionId: sid, message: (params["message"] as string) || "" };
      case "event.session_saved":
        return { type: "session_saved", sessionId: sid };
      default:
        return null;
    }
  }
}
