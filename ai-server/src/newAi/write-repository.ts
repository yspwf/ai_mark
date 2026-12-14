import type { WriteResult } from "./tools";

export type StoredWrite = WriteResult & { finishedAt: string; deduped: boolean };

/**
 * ★ 幂等执行：同一个 key 只真正执行一次。
 * key = pendingWrite.id（计划生成时创建），所以：
 * - 节点被重跑（人工重发/恢复执行）→ 命中缓存，不重复提交退单
 * - 真实场景：这个 Map 换成 DB 唯一约束 + 状态机，语义不变
 */
const executed = new Map<string, StoredWrite>();

export async function executeWriteIdempotent(
  key: string,
  fn: () => Promise<WriteResult>
): Promise<StoredWrite> {
  const hit = executed.get(key);
  if (hit) return { ...hit, deduped: true };
  const result = await fn();
  const stored: StoredWrite = {
    ...result,
    finishedAt: new Date().toISOString(),
    deduped: false,
  };
  executed.set(key, stored);
  return stored;
}
