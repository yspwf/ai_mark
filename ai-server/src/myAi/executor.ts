import { z } from 'zod';
import { toolDefs, type ToolDef } from './tool';

export interface ToolResult {
  ok: boolean;  
  content: string;
}

const registry = new Map<string, ToolDef>(toolDefs.map((d) => [d.name, d]));

/**
 * 执行工具：
 * - 永不 throw，所有错误转成 { ok: false, content: JSON }
 * - 让模型自己看到结构化错误并修正
 */
export async function executeTool(
  name: string,
  rawArgs: string,
  timeoutMs?: number,
): Promise<ToolResult> {
  const def = registry.get(name);
  if (!def) {
    return {
      ok: false,
      content: JSON.stringify({ error: `未知工具: ${name}` }),
    };
  }

  // 1. JSON 解析
  let parsedJson: unknown;
  try {
    parsedJson = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    return {
      ok: false,
      content: JSON.stringify({
        error: '参数不是合法 JSON',
        raw: rawArgs.slice(0, 500),
      }),
    };
  }

  // 2. Zod 校验
  const parsed = def.schema.safeParse(parsedJson);
  if (!parsed.success) {
    return {
      ok: false,
      content: JSON.stringify({
        error: '参数校验失败',
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join('.') || '(root)',
          message: i.message,
          code: i.code,
        })),
      }),
    };
  }

  // 3. 执行（带超时）
  try {
    // safeParse 已保证类型正确，这里的类型擦除是安全的
    const raw = await withTimeout(
      def.handler(parsed.data as never),
      timeoutMs ?? 3000,
      `工具 ${name}`,
    );
    return { ok: true, content: raw };
  } catch (err) {
    return {
      ok: false,
      content: JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
      }),
    };
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} 超时（${ms}ms）`)), ms).unref?.(),
    ),
  ]);
}