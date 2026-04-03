import * as acp from "@agentclientprotocol/sdk";
import { Readable, Writable } from "node:stream";
import { AgentLoopAgent } from "./agent.js";
import { loadConfig } from "./agentloop-client.js";
import { initializeLogger, logger } from "./logger.js";

// Initialize logging infrastructure
initializeLogger();

// ALL console output goes to stderr — stdout is ACP protocol only
// Redirect console methods to logger with fallback to stderr
console.log = (message: any, ...args: any[]) => {
  logger.info(String(message), { args });
  process.stderr.write(
    `${message}${args.length ? " " + args.join(" ") : ""}\n`,
  );
};
console.info = (message: any, ...args: any[]) => {
  logger.info(String(message), { args });
  process.stderr.write(
    `${message}${args.length ? " " + args.join(" ") : ""}\n`,
  );
};
console.warn = (message: any, ...args: any[]) => {
  logger.warn(String(message), { args });
  process.stderr.write(
    `WARN: ${message}${args.length ? " " + args.join(" ") : ""}\n`,
  );
};
console.error = (message: any, ...args: any[]) => {
  logger.error(String(message), undefined, { args });
  process.stderr.write(
    `ERROR: ${message}${args.length ? " " + args.join(" ") : ""}\n`,
  );
};

// Parse CLI args
logger.debug("Starting AgentLoop ACP Bridge", {
  args: process.argv,
  nodeVersion: process.version,
  platform: process.platform,
  arch: process.arch,
  cwd: process.cwd(),
  pid: process.pid,
  ppid: process.ppid,
});

const args = process.argv.slice(2);
logger.debug("Parsing CLI arguments", { args });

let socketPathOverride: string | undefined;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--socket-path" && args[i + 1]) {
    socketPathOverride = args[i + 1];
    logger.debug("Socket path override from CLI", {
      socketPath: socketPathOverride,
    });
    i++;
  } else {
    logger.debug("Unrecognized CLI argument", { arg: args[i], index: i });
  }
}

const config = loadConfig(socketPathOverride);
logger.info("Configuration loaded", {
  socketPath: config.socketPath,
  requestTimeout: config.requestTimeout,
});

// Setup ACP streams (input/output are swapped relative to process perspective)
logger.acp("Setting up ACP streams", {
  stdoutIsTTY: process.stdout.isTTY,
  stdinIsTTY: process.stdin.isTTY,
  hasStdout: !!process.stdout,
  hasStdin: !!process.stdin,
});

const input = Writable.toWeb(process.stdout);
const output = Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>;

logger.debug("Web streams created", {
  inputType: input?.constructor?.name,
  outputType: output?.constructor?.name,
});

const stream = acp.ndJsonStream(input, output);

logger.acp("ACP ndJSON stream created", {
  streamType: stream?.constructor?.name,
});

logger.acp("Creating ACP connection");
const connection = new acp.AgentSideConnection((conn) => {
  logger.acp("New ACP connection established", {
    connectionType: conn?.constructor?.name,
  });
  return new AgentLoopAgent(conn, config);
}, stream);

logger.acp("ACP connection created successfully");

// Graceful shutdown handling
const shutdown = (signal: string) => {
  logger.info(`Received ${signal}, shutting down gracefully`, {
    signal,
    uptime: process.uptime(),
    memoryUsage: process.memoryUsage(),
  });

  // Give a brief moment for any pending logs to flush
  setTimeout(() => {
    logger.info("Shutdown complete");
    process.exit(0);
  }, 100);
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
let exitLogged = false;
process.on("beforeExit", (code) => {
  if (exitLogged) return;
  exitLogged = true;
});

process.on("exit", (code) => {
  // Note: logger might not work here as streams may be closed
  console.error(`Process exit with code: ${code}`);
});

process.on("uncaughtException", (error) => {
  logger.error("Uncaught exception", error, {
    stack: error.stack,
    uptime: process.uptime(),
  });
  process.exit(1);
});

process.on("unhandledRejection", (reason, promise) => {
  logger.error(
    "Unhandled promise rejection",
    reason instanceof Error ? reason : undefined,
    {
      reason: String(reason),
      promise: promise.toString(),
      uptime: process.uptime(),
    },
  );
});

process.stdin.resume(); // Keep process alive

logger.info("AgentLoop ACP Bridge started successfully", {
  pid: process.pid,
  socketPath: config.socketPath,
  requestTimeout: config.requestTimeout,
  memoryUsage: process.memoryUsage(),
});
