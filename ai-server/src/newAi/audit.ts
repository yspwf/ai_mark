export type AuditEvent = {
  ts: string;
  event: string;
  detail: Record<string, unknown>;
};

/** ★ 关键原则：审计记在程序侧的执行点，不能靠 LLM"汇报"它调了什么 */
const log: AuditEvent[] = [];

export function audit(event: string, detail: Record<string, unknown>): void {
  log.push({ ts: new Date().toISOString(), event, detail });
}

export function getAuditLog(): readonly AuditEvent[] {
  return log;
}
