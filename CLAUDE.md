# AgentLoop ACP Bridge — AI Agent Guidelines

## What Is This Project

**agentloop-acp** is a thin TypeScript client that bridges Zed editor (ACP protocol) to the AgentLoop Go server (Unix socket JSON-RPC). It uses the official `@agentclientprotocol/sdk` package.

It is NOT a server — it's a bridge/adapter binary spawned by Zed as a subprocess.

## Build & Test

```bash
npm install
npm run build        # TypeScript → dist/
npm test             # vitest
npm run lint         # tsc --noEmit
npm run dev          # tsx src/index.ts (for development)
```

## Architecture

- `src/index.ts` — Entry point, stdin/stdout ACP setup via SDK
- `src/agent.ts` — AgentLoopAgent implementing acp.Agent interface
- `src/agentloop-client.ts` — AgentLoop server client (Unix socket JSON-RPC)
- `src/session.ts` — Session state, history persistence
- `src/prompt.ts` — ACP prompt block extraction
- `src/tools.ts` — Tool kind mapping, rich titles, diff display
- `src/hitl.ts` — HITL option classification

## Key Design Decisions

- Uses `@agentclientprotocol/sdk` for all ACP protocol handling
- Fresh AgentLoopClient per prompt (clean event channel each time)
- Atomic file writes for session history persistence
- All console output redirected to stderr (stdout is ACP protocol only)
- Config loaded from `~/.config/agentloop/agentloop.yaml` with sensible defaults
- Session history stored in `~/.local/share/agentloop/acp-sessions/`
