// import { PROMPT_VERSION } from "./state";

// type Level = "info" | "warn" | "error";

// function emit(level: Level, event: string, fields: Record<string, unknown> = {}) {
//   const line = JSON.stringify({
//     ts: new Date().toISOString(),
//     level,
//     event,
//     promptVersion: PROMPT_VERSION,
//     ...fields,
//   });
//   if (level === "error") console.error(line);
//   else if (level === "warn") console.warn(line);
//   else console.log(line);
// }

// export const logger = {
//   info: (event: string, f?: Record<string, unknown>) => emit("info", event, f),
//   warn: (event: string, f?: Record<string, unknown>) => emit("warn", event, f),
//   error: (event: string, f?: Record<string, unknown>) => emit("error", event, f),
// };

// src/logger.ts
import { PROMPT_VERSION } from "./state";

export type LogLevel = "info" | "warn" | "error";
export interface LogEntry {
  ts: string;
  level: LogLevel;
  event: string;
  promptVersion: string;
  meta: Record<string, unknown>;
}
export type LogListener = (entry: LogEntry) => void;

const listeners = new Set<LogListener>();
let defaultOutput = true; // 无监听者时直写控制台

function emit(level: LogLevel, event: string, meta: Record<string, unknown> = {}) {
  const entry: LogEntry = { ts: new Date().toISOString(), level, event, promptVersion: PROMPT_VERSION, meta };
  if (listeners.size === 0 && defaultOutput) {
    const line = JSON.stringify(entry);
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
    return;
  }
  for (const fn of listeners) {
    try { fn(entry); } catch (e) { console.error(`[logger] listener error: ${String(e)}`); }
  }
}

export const logger = {
  info: (event: string, meta?: Record<string, unknown>) => emit("info", event, meta),
  warn: (event: string, meta?: Record<string, unknown>) => emit("warn", event, meta),
  error: (event: string, meta?: Record<string, unknown>) => emit("error", event, meta),

  /** 订阅日志条目；返回取消订阅函数 */
  on(fn: LogListener): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  offAll(): void {
    listeners.clear();
  },
  /** 强制恢复直写控制台（默认：有监听者时自动关闭） */
  enableDefaultOutput(enabled: boolean): void {
    defaultOutput = enabled;
  },
};
