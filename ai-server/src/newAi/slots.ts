import { z } from "zod";
import { type WriteTool } from "./tools";

/** ★ schema 反推必填槽位：一份定义同时服务抽取提示 / 缺槽追问 / 执行前校验 */
export function getRequiredSlots(tool: WriteTool): string[] {
  return Object.entries(tool.schema.shape as Record<string, z.ZodTypeAny>)
    .filter(([, field]) => !field.isOptional())
    .map(([key]) => key);
}

/** 缺槽判定：undefined / null / 空白串都算缺 */
// export function missingSlots(tool: WriteTool, args: Record<string, unknown>): string[] {
//   return getRequiredSlots(tool).filter((k) => {
//     const v = args[k];
//     return v === undefined || v === null || (typeof v === "string" && v.trim() === "");
//   });
// }

const SHARED_SLOTS = ["orderId"];

/** 共享槽位传播。★ P0-3：只在下一意图该槽为空时复制——
 *  非空说明用户为它指定了别的订单（"另一个单"），禁止覆盖 */
export function propagateSharedSlots(
  prev: Record<string, unknown>,
  next: Record<string, unknown>
): Record<string, unknown> {
  const merged = { ...next };
  for (const k of SHARED_SLOTS) {
    const empty = merged[k] === undefined || merged[k] === "";
    if (empty && prev[k] !== undefined) merged[k] = prev[k];
  }
  return merged;
}

/** ★ P0-2：只填当前缺失的槽——已收集的值不被后续轮次的 LLM 输出覆盖 */
export function fillMissingSlots(
  tool: WriteTool,
  args: Record<string, unknown>,
  candidates: Record<string, unknown>
): Record<string, unknown> {
  const missing = new Set(missingSlots(tool, args));
  const merged = { ...args };
  for (const [k, v] of Object.entries(candidates)) {
    if (missing.has(k) && typeof v === "string" && v.trim() !== "") merged[k] = v.trim();
  }
  return merged;
}

export function missingSlots(tool: WriteTool, args: Record<string, unknown>): string[] {
  const shape = tool.schema.shape as Record<string, z.ZodTypeAny>;
  return Object.entries(shape)
    .filter(([key, field]) => {
      if (args[key] !== undefined && args[key] !== "") return false;
      // ★ optional 字段不算缺——投诉的 orderId 就是 optional，不该追问。
      // 用 safeParse(undefined) 判断而非 instanceof ZodOptional：兼容 .default() 等变体
      return !field.safeParse(undefined).success;
    })
    .map(([key]) => key);
}

