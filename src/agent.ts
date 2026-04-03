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
import { logger } from "./logger.js";

export class AgentLoopAgent implements acp.Agent {
  private connection: acp.AgentSideConnection;
  private config: AgentLoopConfig;
  private sessions: Map<string, SessionState> = new Map();
  private nextSessionNum = 1;

  constructor(connection: acp.AgentSideConnection, config: AgentLoopConfig) {
    this.connection = connection;
    this.config = config;
  }

  async initialize(
    params: acp.InitializeRequest,
  ): Promise<acp.InitializeResponse> {
    logger.acp("Initialize request received", {
      protocolVersion: params.protocolVersion,
    });

    const response: acp.InitializeResponse = {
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

    logger.acp("Initialize response sent", {
      protocolVersion: response.protocolVersion,
      capabilities: response.agentCapabilities,
    });

    return response;
  }

  async newSession(
    params: acp.NewSessionRequest,
  ): Promise<acp.NewSessionResponse> {
    logger.acp("New session request", {
      cwd: params.cwd,
    });

    const sessionId = `acp-sess-${this.nextSessionNum++}`;
    const sessionState: SessionState = {
      cwd: params.cwd,
      agentLoopSessionId: null,
      history: [],
    };

    this.sessions.set(sessionId, sessionState);

    logger.session("New session created", sessionId, {
      cwd: params.cwd,
      totalSessions: this.sessions.size,
      sessionNum: this.nextSessionNum - 1,
    });

    logger.acp("New session response", { sessionId });
    return { sessionId };
  }

  async loadSession(
    params: acp.LoadSessionRequest,
  ): Promise<acp.LoadSessionResponse> {
    logger.acp("Load session request", {
      sessionId: params.sessionId,
      cwd: params.cwd,
    });

    const existing = this.sessions.get(params.sessionId);
    if (!existing) {
      logger.session("Loading session from disk", params.sessionId, {
        cwd: params.cwd,
      });

      const state: SessionState = {
        cwd: params.cwd,
        agentLoopSessionId: null,
        history: [],
      };

      const persisted = loadSessionHistory(params.sessionId);
      if (persisted) {
        logger.session("Restored session history", params.sessionId, {
          historyLength: persisted.history.length,
          persistedCwd: persisted.cwd,
          diskCwdMatches: persisted.cwd === params.cwd,
        });
        state.history = persisted.history;
        if (persisted.cwd) {
          logger.session(
            "Updating session CWD from persisted state",
            params.sessionId,
            {
              fromCwd: params.cwd,
              toCwd: persisted.cwd,
            },
          );
          state.cwd = persisted.cwd;
        }
      } else {
        logger.session(
          "No persisted session found, starting fresh",
          params.sessionId,
        );
      }

      this.sessions.set(params.sessionId, state);
      logger.session("Session loaded into memory", params.sessionId, {
        historyLength: state.history.length,
        cwd: state.cwd,
        totalSessions: this.sessions.size,
      });
    } else {
      logger.session("Session already loaded in memory", params.sessionId, {
        existingHistoryLength: existing.history.length,
        existingCwd: existing.cwd,
        agentLoopSessionId: existing.agentLoopSessionId,
      });
    }

    logger.acp("Load session response", { sessionId: params.sessionId });
    return {};
  }

  async authenticate(
    _params: acp.AuthenticateRequest,
  ): Promise<acp.AuthenticateResponse | void> {
    return {};
  }

  async setSessionMode(
    _params: acp.SetSessionModeRequest,
  ): Promise<acp.SetSessionModeResponse> {
    return {};
  }

  async cancel(params: acp.CancelNotification): Promise<void> {
    logger.acp("Cancel notification received", {
      sessionId: params.sessionId,
    });

    const state = this.sessions.get(params.sessionId);
    if (!state) {
      logger.session("Cancel request for unknown session", params.sessionId);
      return;
    }

    if (state.agentLoopSessionId && state.activeClient) {
      logger.session("Cancelling active task", params.sessionId, {
        agentLoopSessionId: state.agentLoopSessionId,
        hasActiveClient: true,
      });

      try {
        await state.activeClient.abortTask(state.agentLoopSessionId);
        logger.session("Task cancellation successful", params.sessionId, {
          agentLoopSessionId: state.agentLoopSessionId,
        });
      } catch (error) {
        logger.error(
          "Task cancellation failed",
          error instanceof Error ? error : undefined,
          {
            sessionId: params.sessionId,
            agentLoopSessionId: state.agentLoopSessionId,
            errorMessage:
              error instanceof Error ? error.message : String(error),
          },
        );
      }
    } else {
      logger.session(
        "Cancel request for session with no active task",
        params.sessionId,
        {
          hasAgentLoopSessionId: !!state.agentLoopSessionId,
          hasActiveClient: !!state.activeClient,
          historyLength: state.history.length,
        },
      );
    }
  }

  async prompt(params: acp.PromptRequest): Promise<acp.PromptResponse> {
    logger.acp("Prompt request received", {
      sessionId: params.sessionId,
      promptLength: JSON.stringify(params.prompt).length,
    });

    logger.info("Prompt request received", {
      sessionId: params.sessionId,
      prompt: params.prompt,
      promptLength: JSON.stringify(params.prompt).length,
    });

    try {
      const response = await this.handlePrompt(params);
      logger.acp("Prompt response sent", {
        sessionId: params.sessionId,
        stopReason: response.stopReason,
      });
      return response;
    } catch (error) {
      logger.error(
        "Prompt handling failed",
        error instanceof Error ? error : undefined,
        {
          sessionId: params.sessionId,
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      );
      throw error;
    }
  }

  private async handlePrompt(
    params: acp.PromptRequest,
  ): Promise<acp.PromptResponse> {
    const sessionId = params.sessionId;
    logger.session("Processing prompt request", sessionId, {
      promptBlocks: params.prompt.length,
    });

    const state = this.sessions.get(sessionId);
    if (!state) {
      logger.error("Session not found", undefined, {
        sessionId,
        availableSessions: Array.from(this.sessions.keys()),
      });
      throw new Error(`Session ${sessionId} not found`);
    }

    // 1. Extract prompt text from ACP content blocks
    logger.info("Extracting prompt text from ACP blocks", {
      sessionId,
      blockCount: params.prompt.length,
      blockTypes: params.prompt.map(
        (b) => (b as Record<string, unknown>)["type"] ?? Object.keys(b)[0],
      ),
      rawBlocks: params.prompt.map((b) => JSON.stringify(b).slice(0, 300)),
    });

    const text = extractPromptText(params.prompt, state.cwd);
    if (!text) {
      logger.error("Empty prompt received", undefined, {
        sessionId,
        promptBlocks: params.prompt.length,
        prompt: params.prompt,
      });
      throw new Error("Empty prompt");
    }

    logger.info("Extracted prompt text", {
      sessionId,
      textLength: text.length,
      firstChars: text.slice(0, 100) + (text.length > 100 ? "..." : ""),
    });

    // 2. Append user message to history & build full conversation prompt
    logger.session("Appending user message to history", sessionId, {
      previousHistoryLength: state.history.length,
      messageLength: text.length,
    });

    state.history.push({ role: "user", content: text });

    logger.session("Building conversation prompt", sessionId, {
      totalHistoryLength: state.history.length,
      isFirstTurn: state.history.length === 1,
    });

    const fullPrompt = buildConversationPrompt(state.history);

    logger.info("Conversation prompt built", {
      sessionId,
      fullPromptLength: fullPrompt.length,
      truncated: fullPrompt.includes(
        "[Note: older conversation history has been truncated",
      ),
    });

    // 3. Persist history (crash safety)
    persistSession(sessionId, state.cwd, state.history);

    // 4. Create fresh AgentLoop client & connect
    logger.session("Creating AgentLoop client", sessionId, {
      socketPath: this.config.socketPath,
      requestTimeout: this.config.requestTimeout,
    });

    const client = new AgentLoopClient(this.config);
    state.activeClient = client;

    const connectStart = Date.now();
    try {
      logger.agentloop("Attempting connection", {
        sessionId,
        socketPath: this.config.socketPath,
      });

      await client.connect();

      const connectDuration = Date.now() - connectStart;
      logger.session("Connected to AgentLoop server", sessionId, {
        connectDurationMs: connectDuration,
      });
      logger.agentloop("Connection established", {
        sessionId,
        connectDurationMs: connectDuration,
      });
    } catch (e: unknown) {
      const connectDuration = Date.now() - connectStart;
      state.history.pop(); // Remove the user message we just added

      const msg = e instanceof Error ? e.message : String(e);
      logger.error(
        "Failed to connect to AgentLoop server",
        e instanceof Error ? e : undefined,
        {
          sessionId,
          socketPath: this.config.socketPath,
          connectDurationMs: connectDuration,
          errorMessage: msg,
        },
      );

      state.activeClient = undefined; // Clear the failed client reference
      throw new Error(`Connect failed: ${msg}`);
    }

    // 5. Start task
    const userId = process.env["USER"] || "user";
    let alSessionId: string;

    const startTaskTime = Date.now();
    try {
      logger.session("Starting AgentLoop task", sessionId, {
        userId,
        cwd: state.cwd,
        fullPromptLength: fullPrompt.length,
        source: "zed-acp",
      });
      logger.agentloop("Sending start_task request", {
        sessionId,
        userId,
        cwd: state.cwd,
        promptLength: fullPrompt.length,
      });

      alSessionId = await client.startTask(
        userId,
        fullPrompt,
        state.cwd,
        "zed-acp",
      );

      const startTaskDuration = Date.now() - startTaskTime;
      logger.session("AgentLoop task started", sessionId, {
        alSessionId,
        startTaskDurationMs: startTaskDuration,
      });
      logger.agentloop("start_task response received", {
        sessionId,
        alSessionId,
        startTaskDurationMs: startTaskDuration,
      });
    } catch (e: unknown) {
      const startTaskDuration = Date.now() - startTaskTime;
      state.history.pop(); // Remove the user message we just added

      logger.agentloop("Closing client after start_task failure", {
        sessionId,
      });
      await client.close();

      const msg = e instanceof Error ? e.message : String(e);
      logger.error(
        "Failed to start AgentLoop task",
        e instanceof Error ? e : undefined,
        {
          sessionId,
          startTaskDurationMs: startTaskDuration,
          errorMessage: msg,
        },
      );

      state.activeClient = undefined; // Clear the failed client reference
      throw new Error(`start_task failed: ${msg}`);
    }

    state.agentLoopSessionId = alSessionId;

    // 6. Stream events
    const pendingToolCalls = new Map<
      string,
      Array<{ tcId: string; extraContent: string | null }>
    >();
    let toolCallCounter = 0;
    let assistantResponse = "";
    let eventCounter = 0;

    logger.session("Starting event stream processing", sessionId, {
      alSessionId,
    });

    try {
      await new Promise<void>((resolve, reject) => {
        client.on("event", async (event: AgentEvent) => {
          eventCounter++;
          logger.debug("AgentLoop event received", {
            sessionId,
            alSessionId,
            eventNumber: eventCounter,
            eventType: event.type,
            eventSessionId: event.sessionId,
          });

          try {
            switch (event.type) {
              case "text": {
                const contentLength = (event.content || "").length;
                logger.debug("Text event processing", {
                  sessionId,
                  contentLength,
                  totalResponseLength: assistantResponse.length + contentLength,
                });

                assistantResponse += event.content || "";

                await this.connection.sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: event.content || "" },
                  },
                });

                logger.debug("Text chunk sent to ACP", {
                  sessionId,
                  chunkLength: contentLength,
                });
                break;
              }

              case "tool_use": {
                toolCallCounter++;
                const tcId = `tc-${toolCallCounter}`;

                logger.tool("Tool use started", event.toolName, {
                  sessionId,
                  tcId,
                  alSessionId,
                  toolCallCounter,
                  inputSize: JSON.stringify(event.input || {}).length,
                });

                const title = toolRichTitle(event.toolName!, event.input);
                const extraContent = toolExtraContent(
                  event.toolName!,
                  event.input,
                );
                const toolKind = toolNameToKind(
                  event.toolName!,
                ) as acp.ToolKind;

                logger.debug("Tool use details", {
                  sessionId,
                  tcId,
                  toolName: event.toolName,
                  title,
                  toolKind,
                  hasExtraContent: !!extraContent,
                  input: event.input,
                });

                const queue = pendingToolCalls.get(event.toolName!) || [];
                queue.push({ tcId, extraContent });
                pendingToolCalls.set(event.toolName!, queue);

                logger.debug("Tool call queued", {
                  sessionId,
                  tcId,
                  toolName: event.toolName,
                  queueLength: queue.length,
                  totalPendingTools: pendingToolCalls.size,
                });

                await this.connection.sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "tool_call",
                    toolCallId: tcId,
                    title,
                    kind: toolKind,
                    status: "pending",
                  },
                });

                logger.debug("Tool call ACP update sent", {
                  sessionId,
                  tcId,
                  status: "pending",
                });
                break;
              }

              case "tool_result": {
                logger.tool("Tool result received", event.toolName, {
                  sessionId,
                  alSessionId,
                  success: event.success,
                  outputLength: (event.output || "").length,
                });

                const queue = pendingToolCalls.get(event.toolName!) || [];
                const pending = queue.shift() || {
                  tcId: `tc-unknown-${event.toolName}`,
                  extraContent: null,
                };

                logger.debug("Tool result details", {
                  sessionId,
                  tcId: pending.tcId,
                  toolName: event.toolName,
                  success: event.success,
                  queueLengthAfterShift: queue.length,
                  foundPendingCall:
                    pending.tcId.startsWith("tc-unknown-") === false,
                  hasOutput: !!event.output,
                  hasExtraContent: !!pending.extraContent,
                });

                const display = pending.extraContent ?? event.output ?? "";

                await this.connection.sessionUpdate({
                  sessionId,
                  update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: pending.tcId,
                    status: event.success ? "completed" : "failed",
                    content: [
                      {
                        type: "content",
                        content: { type: "text", text: display },
                      },
                    ],
                  },
                });

                logger.debug("Tool result ACP update sent", {
                  sessionId,
                  tcId: pending.tcId,
                  status: event.success ? "completed" : "failed",
                  displayLength: display.length,
                });
                break;
              }

              case "hitl_auto_approved": {
                toolCallCounter++;
                const tcId = `tc-auto-${toolCallCounter}`;

                logger.hitl("HITL auto-approved", event.requestId, {
                  sessionId,
                  alSessionId,
                  tcId,
                  toolName: event.toolName,
                  riskLevel: event.riskLevel,
                  command: event.command,
                  rule: event.rule,
                });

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

                logger.debug("HITL auto-approved ACP update sent", {
                  sessionId,
                  tcId,
                  riskLevel: event.riskLevel,
                });
                break;
              }

              case "hitl_request": {
                toolCallCounter++;
                const tcId = `tc-hitl-${toolCallCounter}`;

                logger.hitl("HITL permission request", event.requestId, {
                  sessionId,
                  alSessionId,
                  tcId,
                  toolName: event.toolName,
                  riskLevel: event.riskLevel,
                  optionsCount: event.options?.length || 0,
                  details: event.details,
                  command: event.command,
                  workDir: event.workDir,
                  rule: event.rule,
                  method: event.method,
                  toolCategory: event.toolCategory,
                  filePath: event.filePath,
                  reason: event.reason,
                });

                const acpOptions = (event.options || []).map((opt, i) => {
                  const kind = classifyHitlOption(
                    opt,
                  ) as acp.PermissionOptionKind;
                  logger.debug("HITL option classified", {
                    sessionId,
                    tcId,
                    optionIndex: i,
                    optionText: opt,
                    kind,
                  });
                  return {
                    optionId: `opt-${i}`,
                    name: opt,
                    kind,
                  };
                });

                logger.debug("Sending ACP permission request", {
                  sessionId,
                  tcId,
                  optionsCount: acpOptions.length,
                  toolName: event.toolName,
                  details: event.details,
                });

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

                logger.hitl(
                  "ACP permission response received",
                  event.requestId,
                  {
                    sessionId,
                    tcId,
                    outcome: response.outcome,
                    selectedOptionId: response.selectedOptionId,
                  },
                );

                const decision = hitlDecisionFromResponse(
                  response.outcome,
                  event.options || [],
                );

                logger.hitl(
                  "Sending HITL decision to AgentLoop",
                  event.requestId,
                  {
                    sessionId,
                    tcId,
                    decision,
                    originalOutcome: response.outcome,
                  },
                );

                await client.respondHitl(
                  event.sessionId,
                  event.requestId!,
                  decision,
                );

                logger.hitl("HITL decision sent", event.requestId, {
                  sessionId,
                  tcId,
                  decision,
                });
                break;
              }

              case "done": {
                logger.session("AgentLoop task completed", sessionId, {
                  alSessionId,
                  stats: event.stats,
                  responseLength: assistantResponse.length,
                  totalEvents: eventCounter,
                  totalToolCalls: toolCallCounter,
                  finalOutput: event.finalOutput,
                });

                logger.debug("Task completion details", {
                  sessionId,
                  alSessionId,
                  durationMs: event.stats?.duration_ms,
                  toolCalls: event.stats?.tool_calls,
                  tokensUsed: event.stats?.tokens_used,
                  hitlRequests: event.stats?.hitl_requests,
                  pendingToolCallsRemaining: Array.from(
                    pendingToolCalls.entries(),
                  ).map(([tool, queue]) => ({
                    tool,
                    queueLength: queue.length,
                  })),
                });

                resolve();
                break;
              }

              case "error": {
                logger.error("AgentLoop task error", undefined, {
                  sessionId,
                  alSessionId,
                  message: event.message,
                  eventCounter,
                  toolCallCounter,
                  assistantResponseLength: assistantResponse.length,
                });

                // Remove the user message from history since the task failed
                if (state.history[state.history.length - 1]?.role === "user") {
                  logger.session(
                    "Removing user message from history due to task error",
                    sessionId,
                  );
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

        client.on("close", () => {
          logger.agentloop("Client connection closed", {
            sessionId,
            alSessionId,
          });
          resolve();
        });
      });
    } catch (streamError) {
      logger.error(
        "Event stream processing error",
        streamError instanceof Error ? streamError : undefined,
        {
          sessionId,
          alSessionId,
          errorMessage:
            streamError instanceof Error
              ? streamError.message
              : String(streamError),
          eventCounter,
          toolCallCounter,
          assistantResponseLength: assistantResponse.length,
        },
      );
      throw streamError;
    } finally {
      logger.session("Cleaning up AgentLoop client", sessionId, {
        alSessionId,
        eventCounter,
        toolCallCounter,
        assistantResponseLength: assistantResponse.length,
      });

      state.activeClient = undefined;

      try {
        await client.close();
        logger.agentloop("Client closed successfully", {
          sessionId,
          alSessionId,
        });
      } catch (closeError) {
        logger.error(
          "Error closing AgentLoop client",
          closeError instanceof Error ? closeError : undefined,
          {
            sessionId,
            alSessionId,
            errorMessage:
              closeError instanceof Error
                ? closeError.message
                : String(closeError),
          },
        );
      }
    }

    // 7. Store assistant response in history
    if (assistantResponse) {
      logger.session("Storing assistant response in history", sessionId, {
        responseLength: assistantResponse.length,
        historyLengthBefore: state.history.length,
      });

      state.history.push({ role: "assistant", content: assistantResponse });

      logger.debug("Assistant response stored", {
        sessionId,
        historyLengthAfter: state.history.length,
        responsePreview:
          assistantResponse.slice(0, 100) +
          (assistantResponse.length > 100 ? "..." : ""),
      });
    } else {
      logger.session("No assistant response to store", sessionId, {
        alSessionId,
        eventCounter,
        toolCallCounter,
      });
    }

    // 8. Persist final state
    try {
      logger.session("Persisting final session state", sessionId, {
        historyLength: state.history.length,
        cwd: state.cwd,
      });

      persistSession(sessionId, state.cwd, state.history);

      logger.session("Session state persisted successfully", sessionId);
    } catch (persistError) {
      logger.error(
        "Failed to persist session state",
        persistError instanceof Error ? persistError : undefined,
        {
          sessionId,
          errorMessage:
            persistError instanceof Error
              ? persistError.message
              : String(persistError),
        },
      );
      // Don't throw here - the conversation completed successfully
    }

    logger.session("Prompt handling completed successfully", sessionId, {
      alSessionId,
      finalHistoryLength: state.history.length,
      totalEvents: eventCounter,
      totalToolCalls: toolCallCounter,
      assistantResponseLength: assistantResponse.length,
    });

    return { stopReason: "end_turn" };
  }
}
