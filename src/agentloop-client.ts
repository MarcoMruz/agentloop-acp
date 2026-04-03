import net from "node:net";
import readline from "node:readline";
import { EventEmitter } from "node:events";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { parse as parseYaml } from "yaml";
import { validateFileSecurity } from "./security.js";
import { logger } from "./logger.js";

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
  const configDir = path.join(home, ".config/agentloop");
  const validation = validateFileSecurity("agentloop.yaml", configDir, 10 * 1024); // 10KB limit for config
  
  if (validation.isValid && validation.resolvedPath) {
    try {
      const raw = fs.readFileSync(validation.resolvedPath, "utf-8");
      const parsed = parseYaml(raw) as Record<string, unknown> | null;
      const server = parsed?.["server"] as Record<string, unknown> | undefined;
      if (server?.["socket_path"] && typeof server["socket_path"] === "string") {
        let sp = server["socket_path"];
        if (sp.startsWith("~/")) sp = path.join(home, sp.slice(2));
        
        // Validate the socket path for security
        const socketValidation = validateFileSecurity(sp, "/", 0); // Allow any size for sockets
        if (socketValidation.isValid || socketValidation.details?.permissionsValid === false) {
          // Allow if valid or if it's just a permission issue (socket might not exist yet)
          defaults.socketPath = sp;
        } else {
          logger.error("SECURITY REJECTION: Invalid socket path in config", undefined, { 
            reason: socketValidation.reason,
            path: sp 
          });
        }
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      logger.error("SECURITY REJECTION: Config loading failed", error instanceof Error ? error : undefined, { 
        reason,
        configPath: validation.resolvedPath 
      });
      /* use defaults */
    }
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
    const connectStart = Date.now();
    logger.agentloop("Connecting to AgentLoop server", { 
      socketPath: this.config.socketPath,
      requestTimeout: this.config.requestTimeout
    });

    return new Promise((resolve, reject) => {
      this.socket = net.createConnection(this.config.socketPath, () => {
        const connectDuration = Date.now() - connectStart;
        logger.agentloop("Connected to AgentLoop server", { 
          socketPath: this.config.socketPath,
          connectDurationMs: connectDuration
        });
        resolve();
      });

      this.socket.on("error", (error) => {
        const connectDuration = Date.now() - connectStart;
        logger.error("AgentLoop socket connection error", error, { 
          socketPath: this.config.socketPath,
          connectDurationMs: connectDuration,
          errorCode: (error as any)?.code,
          errorMessage: error.message
        });
        reject(error);
      });

      this.socket.on("connect", () => {
        logger.debug("Socket connected event", { socketPath: this.config.socketPath });
      });

      this.socket.on("ready", () => {
        logger.debug("Socket ready event", { socketPath: this.config.socketPath });
      });

      this.rl = readline.createInterface({ input: this.socket });
      
      this.rl.on("line", (line) => {
        logger.debug("Raw line received", { lineLength: line.length });
        this.handleLine(line);
      });
      
      this.rl.on("close", () => {
        logger.agentloop("Connection closed", { socketPath: this.config.socketPath });
        this.emit("close");
      });
      
      this.rl.on("error", (error) => {
        logger.debug("Readline error (socket error already handled)", { 
          errorMessage: error?.message,
          socketPath: this.config.socketPath 
        });
      });
    });
  }

  async close(): Promise<void> {
    logger.agentloop("Closing connection", { 
      hasSocket: !!this.socket,
      hasReadline: !!this.rl,
      pendingRequests: this.pendingRequests.size
    });

    // Cancel all pending requests
    if (this.pendingRequests.size > 0) {
      logger.debug("Cancelling pending requests", { count: this.pendingRequests.size });
      
      for (const [id, pending] of this.pendingRequests.entries()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Connection closed"));
        logger.debug("Cancelled pending request", { requestId: id });
      }
      this.pendingRequests.clear();
    }

    if (this.rl) {
      this.rl.close();
      this.rl = null;
      logger.debug("Readline interface closed");
    }

    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
      logger.debug("Socket destroyed");
    }

    logger.agentloop("Connection cleanup completed");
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
    if (!this.socket) {
      logger.error("Attempted to send request on disconnected socket", undefined, { method });
      throw new Error("Not connected");
    }

    const id = this.nextId++;
    const requestStart = Date.now();
    const msg = JSON.stringify({ jsonrpc: "2.0", method, params, id }) + "\n";

    logger.debug("Sending request to AgentLoop", { 
      method, 
      id, 
      messageLength: msg.length,
      paramsSize: JSON.stringify(params).length,
      pendingRequestsBefore: this.pendingRequests.size
    });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const duration = Date.now() - requestStart;
        this.pendingRequests.delete(id);
        
        logger.warn("Request timeout", { 
          method, 
          id, 
          timeout: this.config.requestTimeout,
          actualDurationMs: duration,
          pendingRequestsAfterTimeout: this.pendingRequests.size
        });
        
        reject(new Error(`Request ${method} timed out after ${this.config.requestTimeout}ms`));
      }, this.config.requestTimeout);

      this.pendingRequests.set(id, { 
        resolve: (value: unknown) => {
          const duration = Date.now() - requestStart;
          logger.debug("Request completed successfully", { 
            method, 
            id, 
            durationMs: duration,
            hasResult: value != null
          });
          resolve(value);
        }, 
        reject: (error: Error) => {
          const duration = Date.now() - requestStart;
          logger.debug("Request failed", { 
            method, 
            id, 
            durationMs: duration,
            errorMessage: error.message
          });
          reject(error);
        }, 
        timer 
      });

      try {
        this.socket!.write(msg);
        logger.debug("Request message written to socket", { method, id, messageLength: msg.length });
      } catch (writeError) {
        clearTimeout(timer);
        this.pendingRequests.delete(id);
        const duration = Date.now() - requestStart;
        
        logger.error("Failed to write request to socket", writeError instanceof Error ? writeError : undefined, {
          method,
          id,
          durationMs: duration,
          errorMessage: writeError instanceof Error ? writeError.message : String(writeError)
        });
        
        reject(writeError);
      }
    });
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) {
      logger.debug("Empty line received, skipping");
      return;
    }

    logger.debug("Processing JSON-RPC line", { lineLength: trimmed.length });

    let json: Record<string, unknown>;
    try { 
      json = JSON.parse(trimmed) as Record<string, unknown>; 
    } catch (parseError) {
      logger.error("Failed to parse JSON-RPC message", parseError instanceof Error ? parseError : undefined, {
        lineLength: trimmed.length,
        firstChars: trimmed.slice(0, 100),
        errorMessage: parseError instanceof Error ? parseError.message : String(parseError)
      });
      return;
    }

    logger.debug("JSON-RPC message parsed", {
      hasId: json["id"] != null,
      hasMethod: !!json["method"],
      hasResult: json["result"] != null,
      hasError: json["error"] != null,
      hasParams: json["params"] != null
    });

    // Response (has id, no method)
    if (json["id"] != null && !json["method"]) {
      const id = json["id"] as number;
      logger.debug("Processing JSON-RPC response", { requestId: id });
      
      const pending = this.pendingRequests.get(id);
      if (pending) {
        this.pendingRequests.delete(id);
        clearTimeout(pending.timer);
        
        logger.debug("Found pending request for response", { 
          requestId: id,
          remainingPendingRequests: this.pendingRequests.size
        });

        if (json["error"]) {
          const err = json["error"] as Record<string, unknown>;
          logger.error("AgentLoop request failed", undefined, { 
            requestId: id, 
            error: err["message"] || "RPC error",
            code: err["code"],
            data: err["data"]
          });
          pending.reject(new Error((err["message"] as string) || "RPC error"));
        } else {
          logger.debug("AgentLoop request completed", { 
            requestId: id, 
            hasResult: json["result"] != null,
            resultType: typeof json["result"]
          });
          pending.resolve(json["result"] ?? null);
        }
      } else {
        logger.warn("Received response for unknown request ID", { 
          requestId: id,
          currentPendingRequests: Array.from(this.pendingRequests.keys())
        });
      }
      return;
    }

    // Notification (event from server — no id, has method)
    if (json["method"]) {
      const method = json["method"] as string;
      const params = (json["params"] as Record<string, unknown>) || {};
      
      logger.debug("Processing JSON-RPC notification", { 
        method,
        hasParams: Object.keys(params).length > 0,
        paramKeys: Object.keys(params)
      });

      const event = this.parseEvent(method, params);
      if (event) {
        logger.debug("AgentLoop event received", { 
          type: event.type, 
          sessionId: event.sessionId,
          toolName: event.toolName,
          hasRequestId: !!event.requestId,
          hasOutput: !!event.output,
          hasDetails: !!event.details
        });
        this.emit("event", event);
      } else {
        logger.warn("Unknown event method from AgentLoop", { 
          method,
          params: Object.keys(params)
        });
      }
    } else {
      logger.warn("Received JSON-RPC message without method or id", {
        keys: Object.keys(json),
        jsonrpc: json["jsonrpc"]
      });
    }
  }

  private parseEvent(method: string, params: Record<string, unknown>): AgentEvent | null {
    const sid = (params["sessionId"] as string) || "";
    
    logger.debug("Parsing event", { 
      method, 
      sessionId: sid,
      paramKeys: Object.keys(params)
    });

    switch (method) {
      case "event.text": {
        const content = (params["content"] as string) || "";
        logger.debug("Parsed text event", { 
          sessionId: sid, 
          contentLength: content.length 
        });
        return { type: "text", sessionId: sid, content };
      }
      
      case "event.tool_use": {
        const toolName = (params["toolName"] as string) || "";
        const input = params["input"];
        logger.debug("Parsed tool_use event", { 
          sessionId: sid, 
          toolName,
          hasInput: input != null,
          inputType: typeof input
        });
        return { type: "tool_use", sessionId: sid, toolName, input };
      }
      
      case "event.tool_result": {
        const toolName = (params["toolName"] as string) || "";
        const output = (params["output"] as string) || "";
        const success = !!params["success"];
        logger.debug("Parsed tool_result event", { 
          sessionId: sid, 
          toolName,
          outputLength: output.length,
          success
        });
        return {
          type: "tool_result", sessionId: sid,
          toolName,
          output,
          success,
        };
      }
      case "event.hitl_request": {
        const requestId = (params["requestId"] as string) || "";
        const toolName = (params["toolName"] as string) || "";
        const details = (params["details"] as string) || "";
        const options = Array.isArray(params["options"])
          ? (params["options"] as unknown[]).filter((o): o is string => typeof o === "string")
          : [];
        
        logger.debug("Parsed hitl_request event", { 
          sessionId: sid, 
          requestId,
          toolName,
          detailsLength: details.length,
          optionsCount: options.length,
          riskLevel: params["riskLevel"],
          command: params["command"],
          workDir: params["workDir"]
        });

        return {
          type: "hitl_request", sessionId: sid,
          requestId,
          toolName,
          details,
          options,
          command: params["command"] as string | undefined,
          workDir: params["workDir"] as string | undefined,
          rule: params["rule"] as string | undefined,
          method: params["method"] as string | undefined,
          toolCategory: params["toolCategory"] as string | undefined,
          filePath: params["filePath"] as string | undefined,
          riskLevel: params["riskLevel"] as string | undefined,
          reason: params["reason"] as string | undefined,
        };
      }
      
      case "event.hitl_auto_approved": {
        const requestId = (params["requestId"] as string) || "";
        const toolName = (params["toolName"] as string) || "";
        const riskLevel = (params["riskLevel"] as string) || "";
        
        logger.debug("Parsed hitl_auto_approved event", { 
          sessionId: sid, 
          requestId,
          toolName,
          riskLevel,
          command: params["command"],
          rule: params["rule"]
        });

        return {
          type: "hitl_auto_approved", sessionId: sid,
          requestId,
          toolName,
          riskLevel,
          command: (params["command"] as string) || "",
          rule: (params["rule"] as string) || "",
        };
      }
      
      case "event.done": {
        const finalOutput = (params["output"] as string) || "";
        const stats = (params["stats"] as TaskStats) || { duration_ms: 0, tool_calls: 0, hitl_requests: 0 };
        
        logger.debug("Parsed done event", { 
          sessionId: sid, 
          finalOutputLength: finalOutput.length,
          stats
        });

        return {
          type: "done", sessionId: sid,
          finalOutput,
          stats,
        };
      }
      
      case "event.error": {
        const message = (params["message"] as string) || "";
        logger.debug("Parsed error event", { 
          sessionId: sid, 
          messageLength: message.length,
          message
        });
        return { type: "error", sessionId: sid, message };
      }
      
      case "event.session_saved": {
        logger.debug("Parsed session_saved event", { sessionId: sid });
        return { type: "session_saved", sessionId: sid };
      }
      
      default: {
        logger.debug("Unknown event method", { 
          method, 
          sessionId: sid,
          availableParams: Object.keys(params)
        });
        return null;
      }
    }
  }
}
