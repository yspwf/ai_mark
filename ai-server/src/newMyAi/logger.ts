import { PROMPT_VERSION } from "./state.js";

type Level = "info" | "warn" | "error";

function emit(level: Level, event: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    promptVersion: PROMPT_VERSION,
    ...fields,
  });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const logger = {
  info: (event: string, f?: Record<string, unknown>) => emit("info", event, f),
  warn: (event: string, f?: Record<string, unknown>) => emit("warn", event, f),
  error: (event: string, f?: Record<string, unknown>) => emit("error", event, f),
};