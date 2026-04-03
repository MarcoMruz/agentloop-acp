# AgentLoop ACP Bridge

A TypeScript bridge connecting Zed editor's Agent Communication Protocol (ACP) to the AgentLoop Go server via Unix socket JSON-RPC.

## Overview

**agentloop-acp** is a lightweight adapter that enables Zed editor to communicate with AgentLoop agents. It translates ACP protocol messages to AgentLoop's JSON-RPC format and handles prompt processing, file attachments, and session management.

## Quick Start

```bash
# Install dependencies
npm install

# Build the project
npm run build

# Run tests
npm test

# Development mode
npm run dev
```

## Installation

1. Build the project: `npm run build`
2. The binary is available at `dist/index.js`
3. Configure Zed editor to use `agentloop-acp` as an ACP provider

## Features

### Markdown File Links

The bridge supports inline file references using standard markdown link syntax in your prompts:

```markdown
Please review these files:
- [Main component](src/components/App.tsx)
- [Configuration](config/settings.yaml)
- [Test file](tests/integration.test.ts)

Fix the authentication bug in [auth.ts](src/auth/auth.ts)
```

**Supported Syntax:**
- Standard markdown links: `[description](path/to/file)`
- Relative paths: `src/file.ts`, `./file.js`, `../config.yaml`
- Files are automatically embedded as context in the prompt

### File Processing Limits

| Limit | Value | Description |
|-------|-------|-------------|
| **File Size** | 100 KB | Maximum size per file |
| **Line Count** | 1,000 lines | Maximum lines per file (truncated if exceeded) |
| **File Count** | 10 files | Maximum files per prompt |

### Supported File Types

**Text/Code Files (Allowed):**
```
.txt .md .json .yaml .yml .toml .ini .env
.js .ts .jsx .tsx .mjs .cjs
.py .go .rs .java .c .cpp .h .hpp
.css .scss .sass .less
.html .htm .xml .svg
.php .rb .sh .bash .zsh .fish
.sql .graphql .gql
.vue .svelte .astro
.dockerfile .gitignore .gitattributes
.conf .config .properties
.log .csv .tsv
```

**Binary Files (Blocked):**
```
.exe .bin .dll .so .dylib .app .dmg .pkg
.zip .tar .gz .bz2 .xz .7z .rar .iso
.jpg .jpeg .png .gif .bmp .tiff .webp .ico
.mp3 .wav .flac .ogg .m4a .aac
.mp4 .avi .mov .mkv .webm .flv
.pdf .doc .docx .xls .xlsx .ppt .pptx
.sqlite .db .mdb .class .jar .war .ear
```

### Security Restrictions

The bridge implements comprehensive security validation:

- **Path Traversal Protection**: No `../` or absolute paths allowed
- **Hidden File Blocking**: Files starting with `.` are blocked
- **Binary Detection**: Magic byte analysis prevents binary file inclusion
- **File Existence**: Only readable, existing files are processed
- **Content Analysis**: Files with >10% non-printable characters are rejected

### Usage Examples

#### Basic File Reference
```markdown
Can you review [my implementation](src/auth.ts) and suggest improvements?
```

#### Multiple Files
```markdown
These files work together:
- [Main logic](src/core/engine.ts)
- [Configuration](config/app.yaml) 
- [Tests](tests/engine.test.ts)

Please ensure they're compatible with the new API.
```

#### Project Documentation
```markdown
Update the documentation:
- [README](README.md) - needs installation steps
- [API docs](docs/api.md) - missing new endpoints
```

## Architecture

```
┌─────────────┐    ACP Protocol    ┌──────────────────┐    JSON-RPC    ┌─────────────────┐
│ Zed Editor  │ ◄──────────────── │ agentloop-acp    │ ◄─────────────► │ AgentLoop       │
│             │   stdin/stdout     │ (this bridge)    │  Unix Socket    │ Go Server       │
└─────────────┘                    └──────────────────┘                 └─────────────────┘
```

### Key Components

- **`src/index.ts`** - Entry point, ACP protocol setup
- **`src/agent.ts`** - Core AgentLoopAgent implementing ACP interface
- **`src/prompt.ts`** - Markdown link processing and prompt extraction
- **`src/security.ts`** - File validation and security controls
- **`src/agentloop-client.ts`** - AgentLoop server communication
- **`src/session.ts`** - Session state and history persistence

## Configuration

Config is loaded from `~/.config/agentloop/agentloop.yaml`:

```yaml
server:
  socket: /tmp/agentloop.sock  # Unix socket path
  timeout: 30000               # Request timeout (ms)

files:
  max_size: 102400            # Max file size (100KB)
  max_count: 10               # Max files per prompt
  max_lines: 1000             # Max lines per file
```

## Development

### Project Structure
```
agentloop-acp/
├── src/
│   ├── index.ts           # Entry point
│   ├── agent.ts           # ACP agent implementation
│   ├── prompt.ts          # Markdown processing
│   ├── security.ts        # File security validation
│   ├── agentloop-client.ts # Server communication
│   ├── session.ts         # Session management
│   ├── tools.ts           # Tool mapping
│   └── hitl.ts            # Human-in-the-loop handling
├── tests/                 # Test files
├── dist/                  # Compiled output
└── package.json
```

### Testing
```bash
npm test              # Run all tests
npm run test:watch    # Watch mode
npm run lint          # Type checking
```

### Key Design Principles

- **Security First**: Comprehensive file validation and path protection
- **Protocol Compliance**: Full ACP protocol compatibility via official SDK
- **Clean Sessions**: Fresh client connection per prompt for isolation
- **Error Handling**: Graceful degradation with detailed error reporting
- **Performance**: Efficient file processing with configurable limits

## Error Handling

The bridge provides detailed error reporting for common issues:

```typescript
// File not found
"[Security validation failed: File not found]"

// File too large
"[Security validation failed: File too large: 150KB > 100KB limit]"

// Unsupported file type
"[Security validation failed: Forbidden file type: .exe]"

// Path traversal attempt
"[Security validation failed: Path traversal detected]"
```

## License

Apache-2.0

## Requirements

- Node.js ≥ 20
- TypeScript 5.7+
- Running AgentLoop Go server with Unix socket