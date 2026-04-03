import winston from "winston";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

export interface LoggerConfig {
  level: string;
  logDir: string;
  maxFiles: number;
  maxSize: string;
  enableConsole: boolean;
}

export function getDefaultLoggerConfig(): LoggerConfig {
  return {
    level: process.env.NODE_ENV === "development" ? "debug" : "info",
    logDir: path.join(os.homedir(), ".local/share/agentloop/logs"),
    maxFiles: 10,
    maxSize: "10m",
    enableConsole: process.env.NODE_ENV === "development",
  };
}

export function createLogger(config?: Partial<LoggerConfig>): winston.Logger {
  const finalConfig = { ...getDefaultLoggerConfig(), ...config };
  
  // Ensure log directory exists
  try {
    fs.mkdirSync(finalConfig.logDir, { recursive: true });
  } catch (error) {
    // If we can't create the log directory, fall back to current directory
    console.error(`Failed to create log directory ${finalConfig.logDir}, falling back to current directory:`, error);
    finalConfig.logDir = process.cwd();
  }

  const transports: winston.transport[] = [];

  // File transport with rotation for general logs
  transports.push(
    new winston.transports.File({
      filename: path.join(finalConfig.logDir, "agentloop-acp.log"),
      level: finalConfig.level,
      maxsize: parseSize(finalConfig.maxSize),
      maxFiles: finalConfig.maxFiles,
      tailable: true,
    })
  );

  // Separate file for errors
  transports.push(
    new winston.transports.File({
      filename: path.join(finalConfig.logDir, "agentloop-acp-error.log"),
      level: "error",
      maxsize: parseSize(finalConfig.maxSize),
      maxFiles: finalConfig.maxFiles,
      tailable: true,
    })
  );

  // Console transport for development
  if (finalConfig.enableConsole) {
    transports.push(
      new winston.transports.Console({
        level: finalConfig.level,
        format: winston.format.combine(
          winston.format.colorize(),
          winston.format.simple()
        ),
      })
    );
  }

  const logger = winston.createLogger({
    level: finalConfig.level,
    format: winston.format.combine(
      winston.format.timestamp({ format: "YYYY-MM-DD HH:mm:ss" }),
      winston.format.errors({ stack: true }),
      winston.format.json()
    ),
    transports,
    // Don't exit on handled exceptions
    exitOnError: false,
  });

  // Handle uncaught exceptions and unhandled rejections
  logger.exceptions.handle(
    new winston.transports.File({
      filename: path.join(finalConfig.logDir, "agentloop-acp-exceptions.log"),
      maxsize: parseSize(finalConfig.maxSize),
      maxFiles: finalConfig.maxFiles,
    })
  );

  logger.rejections.handle(
    new winston.transports.File({
      filename: path.join(finalConfig.logDir, "agentloop-acp-rejections.log"),
      maxsize: parseSize(finalConfig.maxSize),
      maxFiles: finalConfig.maxFiles,
    })
  );

  return logger;
}

function parseSize(sizeStr: string): number {
  const match = sizeStr.match(/^(\d+)([kmg]?)$/i);
  if (!match) return 10 * 1024 * 1024; // 10MB default

  const num = parseInt(match[1], 10);
  const unit = (match[2] || "").toLowerCase();

  switch (unit) {
    case "k": return num * 1024;
    case "m": return num * 1024 * 1024;
    case "g": return num * 1024 * 1024 * 1024;
    default: return num;
  }
}

// Global logger instance
let globalLogger: winston.Logger | null = null;

export function initializeLogger(config?: Partial<LoggerConfig>): winston.Logger {
  if (globalLogger) {
    globalLogger.close();
  }
  globalLogger = createLogger(config);
  return globalLogger;
}

export function getLogger(): winston.Logger {
  if (!globalLogger) {
    globalLogger = createLogger();
  }
  return globalLogger;
}

// Convenience functions for common logging patterns
export const logger = {
  debug: (message: string, meta?: any) => getLogger().debug(message, meta),
  info: (message: string, meta?: any) => getLogger().info(message, meta),
  warn: (message: string, meta?: any) => getLogger().warn(message, meta),
  error: (message: string, error?: Error | any, meta?: any) => {
    if (error instanceof Error) {
      getLogger().error(message, { error: error.message, stack: error.stack, ...meta });
    } else if (error) {
      getLogger().error(message, { error, ...meta });
    } else {
      getLogger().error(message, meta);
    }
  },
  
  // Structured logging helpers
  acp: (action: string, data?: any) => getLogger().info(`ACP: ${action}`, { component: "acp", ...data }),
  agentloop: (action: string, data?: any) => getLogger().info(`AgentLoop: ${action}`, { component: "agentloop", ...data }),
  session: (action: string, sessionId?: string, data?: any) => getLogger().info(`Session: ${action}`, { component: "session", sessionId, ...data }),
  tool: (action: string, toolName?: string, data?: any) => getLogger().info(`Tool: ${action}`, { component: "tool", toolName, ...data }),
  hitl: (action: string, requestId?: string, data?: any) => getLogger().info(`HITL: ${action}`, { component: "hitl", requestId, ...data }),
};