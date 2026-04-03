import * as acp from "@agentclientprotocol/sdk";
import { Readable, Writable } from "node:stream";
import { AgentLoopAgent } from "./agent.js";
import { loadConfig } from "./agentloop-client.js";

// ALL console output goes to stderr — stdout is ACP protocol only
console.log = console.error;
console.info = console.error;
console.warn = console.error;

// Parse CLI args
const args = process.argv.slice(2);
let socketPathOverride: string | undefined;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--socket-path" && args[i + 1]) {
    socketPathOverride = args[i + 1];
    i++;
  }
}

const config = loadConfig(socketPathOverride);

// Setup ACP streams (input/output are swapped relative to process perspective)
const input = Writable.toWeb(process.stdout);
const output = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>;
const stream = acp.ndJsonStream(input, output);

new acp.AgentSideConnection(
  (conn) => new AgentLoopAgent(conn, config),
  stream,
);

process.stdin.resume(); // Keep process alive
