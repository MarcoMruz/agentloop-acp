import * as acp from "@agentclientprotocol/sdk";
import {
  AgentLoopClient,
  type AgentLoopConfig,
  type AgentEvent,
} from "./agentloop-client.js";
import {
  type SessionState,
  persistSession,
  loadSessionHistory,
  buildConversationPrompt,
} from "./session.js";
import { extractPromptText } from "./prompt.js";
import { toolRichTitle, toolExtraContent, toolNameToKind } from "./tools.js";
import { classifyHitlOption, hitlDecisionFromResponse } from "./hitl.js";

export class AgentLoopAgent implements acp.Agent {
  private connection: acp.AgentSideConnection;
  private config: AgentLoopConfig;
  private sessions: Map<string, SessionState> = new Map();
  private nextSessionNum = 1;

  constructor(connection: acp.AgentSideConnection, config: AgentLoopConfig) {
    this.connection = connection;
    this.config = config;
  }

  async initialize(_params: acp.InitializeRequest): Promise<acp.InitializeResponse> {
    return {
      protocolVersion: acp.PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: {
          image: false,
          audio: false,
          embeddedContext: true,
        },
      },
      agentInfo: {
        name: "agentloop",
        title: "AgentLoop",
        version: "0.1.0",
      },
    };
  }

  async newSession(params: acp.NewSessionRequest): Promise<acp.NewSessionResponse> {
    const sessionId = `acp-sess-${this.nextSessionNum++}`;
    this.sessions.set(sessionId, {
      cwd: params.cwd,
      agentLoopSessionId: null,
      history: [],
    });
    return { sessionId };
  }

  async loadSession(params: acp.LoadSessionRequest): Promise<acp.LoadSessionResponse> {
    const existing = this.sessions.get(params.sessionId);
    if (!existing) {
      const state: SessionState = {
        cwd: params.cwd,
        agentLoopSessionId: null,
        history: [],
      };
      const persisted = loadSessionHistory(params.sessionId);
      if (persisted) {
        state.history = persisted.history;
        if (persisted.cwd) state.cwd = persisted.cwd;
      }
      this.sessions.set(params.sessionId, state);
    }
    return {};
  }

  async authenticate(_params: acp.AuthenticateRequest): Promise<acp.AuthenticateResponse | void> {
    return {};
  }

  async setSessionMode(_params: acp.SetSessionModeRequest): Promise<acp.SetSessionModeResponse> {
    return {};
  }

  async cancel(params: acp.CancelNotification): Promise<void> {
    const state = this.sessions.get(params.sessionId);
    if (state?.agentLoopSessionId && state.activeClient) {
      await state.activeClient.abortTask(state.agentLoopSessionId);
    }
  }

  async prompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
    return await this.handlePrompt(params);
  }

  private async handlePrompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
    const sessionId = params.sessionId;
    const state = this.sessions.get(sessionId);
    if (!state) throw new Error(`Session ${sessionId} not found`);

    // 1. Extract prompt text from ACP content blocks
    const text = extractPromptText(params.prompt);
    if (!text) throw new Error("Empty prompt");

    // 2. Append user message to history & build full conversation prompt
    state.history.push({ role: "user", content: text });
    const fullPrompt = buildConversationPrompt(state.history);

    // 3. Persist history (crash safety)
    persistSession(sessionId, state.cwd, state.history);

    // 4. Create fresh AgentLoop client & connect
    const client = new AgentLoopClient(this.config);
    state.activeClient = client;

    try {
      await client.connect();
    } catch (e: unknown) {
      state.history.pop();
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`Connect failed: ${msg}`);
    }

    // 5. Start task
    const userId = process.env["USER"] || "user";
    let alSessionId: string;
    try {
      alSessionId = await client.startTask(userId, fullPrompt, state.cwd, "zed-acp");
    } catch (e: unknown) {
      state.history.pop();
      await client.close();
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`start_task failed: ${msg}`);
    }

    state.agentLoopSessionId = alSessionId;

    // 6. Stream events
    const pendingToolCalls = new Map<string, Array<{ tcId: string; extraContent: string | null }>>();
    let toolCallCounter = 0;
    let assistantResponse = "";

    try {
      await new Promise<void>((resolve, reject) => {
        client.on("event", async (event: AgentEvent) => {
          try {
            switch (event.type) {
              case "text": {
                assistantResponse += event.content || "";
                await this.connection.sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: event.content || "" },
                  },
                });
                break;
              }

              case "tool_use": {
                toolCallCounter++;
                const tcId = `tc-${toolCallCounter}`;
                const title = toolRichTitle(event.toolName!, event.input);
                const extraContent = toolExtraContent(event.toolName!, event.input);

                const queue = pendingToolCalls.get(event.toolName!) || [];
                queue.push({ tcId, extraContent });
                pendingToolCalls.set(event.toolName!, queue);

                await this.connection.sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "tool_call",
                    toolCallId: tcId,
                    title,
                    kind: toolNameToKind(event.toolName!) as acp.ToolKind,
                    status: "pending",
                  },
                });
                break;
              }

              case "tool_result": {
                const queue = pendingToolCalls.get(event.toolName!) || [];
                const pending = queue.shift() || { tcId: `tc-unknown-${event.toolName}`, extraContent: null };

                const display = pending.extraContent ?? event.output ?? "";

                await this.connection.sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: pending.tcId,
                    status: event.success ? "completed" : "failed",
                    content: [{ type: "content", content: { type: "text", text: display } }],
                  },
                });
                break;
              }

              case "hitl_auto_approved": {
                toolCallCounter++;
                const tcId = `tc-auto-${toolCallCounter}`;
                await this.connection.sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "tool_call",
                    toolCallId: tcId,
                    title: `Auto-approved [${event.riskLevel}]: ${event.toolName}`,
                    kind: toolNameToKind(event.toolName!) as acp.ToolKind,
                    status: "completed",
                  },
                });
                break;
              }

              case "hitl_request": {
                toolCallCounter++;
                const tcId = `tc-hitl-${toolCallCounter}`;

                const acpOptions = (event.options || []).map((opt, i) => ({
                  optionId: `opt-${i}`,
                  name: opt,
                  kind: classifyHitlOption(opt) as acp.PermissionOptionKind,
                }));

                const response = await this.connection.requestPermission({
                  sessionId,
                  toolCall: {
                    toolCallId: tcId,
                    toolName: event.toolName!,
                    title: event.details!,
                    rawInput: event.details!,
                    kind: toolNameToKind(event.toolName!) as acp.ToolKind,
                  },
                  options: acpOptions,
                });

                const decision = hitlDecisionFromResponse(response.outcome, event.options || []);
                await client.respondHitl(event.sessionId, event.requestId!, decision);
                break;
              }

              case "done": {
                resolve();
                break;
              }

              case "error": {
                if (state.history[state.history.length - 1]?.role === "user") {
                  state.history.pop();
                }
                reject(new Error(event.message || "Task error"));
                break;
              }
            }
          } catch (e) {
            reject(e);
          }
        });

        client.on("close", () => resolve());
      });
    } finally {
      state.activeClient = undefined;
      await client.close();
    }

    // 7. Store assistant response in history
    if (assistantResponse) {
      state.history.push({ role: "assistant", content: assistantResponse });
    }

    // 8. Persist final state
    persistSession(sessionId, state.cwd, state.history);

    return { stopReason: "end_turn" };
  }
}
