export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

let minLevel: LogLevel = (process.env.LOG_LEVEL as LogLevel | undefined) ?? 'info';

export function setLogLevel(level: LogLevel): void {
  minLevel = level;
}

function formatLine(level: LogLevel, message: string, meta?: Record<string, unknown>): string {
  const ts = new Date().toISOString();
  const prefix = `[${ts}] [${level.toUpperCase()}]`;
  if (!meta || Object.keys(meta).length === 0) {
    return `${prefix} ${message}`;
  }
  return `${prefix} ${message} ${JSON.stringify(meta)}`;
}

export const logger = {
  debug(message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY.debug >= LEVEL_PRIORITY[minLevel]) {
      console.log(formatLine('debug', message, meta));
    }
  },
  info(message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY.info >= LEVEL_PRIORITY[minLevel]) {
      console.log(formatLine('info', message, meta));
    }
  },
  warn(message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY.warn >= LEVEL_PRIORITY[minLevel]) {
      console.warn(formatLine('warn', message, meta));
    }
  },
  error(message: string, meta?: Record<string, unknown>): void {
    if (LEVEL_PRIORITY.error >= LEVEL_PRIORITY[minLevel]) {
      console.error(formatLine('error', message, meta));
    }
  },
};
