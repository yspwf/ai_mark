import { Annotation } from "@langchain/langgraph";
import { z } from "zod";
import { HumanMessage, AIMessage } from "@langchain/core/messages";

export const PROMPT_VERSION = "v1.1.0";
export const MAX_ASK_COUNT = 3;

export const INTENT_TO_NODE = {
  order_query: "slotCheck",
  refund: "slotCheck",
  logistics: "slotCheck",
  complaint: "slotCheck",
  human_handoff: "slotCheck",
  product_consult: "finalize",
  unclear: "clarify",
  out_of_scope: "outOfScope",  // 明确但超出范围，礼貌拒绝 + 引导回电商
} as const;

export const NEXT_NODE_KEYS = ["slotCheck", "finalize", "clarify", "outOfScope"] as const;

export type IntentKey = keyof typeof INTENT_TO_NODE;
export type NextNode = (typeof INTENT_TO_NODE)[IntentKey];
export const INTENT_KEYS = Object.keys(INTENT_TO_NODE) as [IntentKey, ...IntentKey[]];
// export const NEXT_NODE_KEYS = ["slotCheck", "finalize", "clarify"] as const;

// export const REQUIRED_SLOTS: Record<string, string[]> = {
//   order_query: ["order_id"],
//   refund: ["order_id", "refund_reason"],
//   logistics: ["order_id"],
//   complaint: ["order_id", "dispute_description", "charge_amount"],
//   human_handoff: ["handoff_reason"],
//   product_consult: [],
//   unclear: [],
// };

export const REQUIRED_SLOTS: Record<string, string[]> = {
  order_query: ["order_id"],
  refund: ["order_id", "refund_reason"],
  logistics: ["order_id"],
  complaint: ["order_id", "dispute_description", "charge_amount"],
  human_handoff: ["handoff_reason"],
  product_consult: [],
  unclear: [],
  out_of_scope: [],              // ← 新增，无必采字段
};

export const IntentSchema = z.object({
  intent: z.enum(INTENT_KEYS),
  next_node: z.enum(NEXT_NODE_KEYS),
  reasoning: z.string(),
});

export const SlotCheckSchema = z.object({
  slots: z.record(z.string(), z.string().nullable()),
  missing_fields: z.array(z.string()),
  route_decision: z.enum(["complete", "ask", "handoff"]),
  follow_up_question: z.string().nullable(),
});

export const SupportState = Annotation.Root({
  messages: Annotation<Array<HumanMessage | AIMessage>>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
  threadId: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  intent: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  nextNode: Annotation<NextNode>({ reducer: (_, b) => b, default: () => "clarify" }),
  reasoning: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  slots: Annotation<Record<string, string | null>>({
    reducer: (a, b) => ({ ...a, ...b }),
    default: () => ({}),
  }),
  missingFields: Annotation<string[]>({ reducer: (_, b) => b, default: () => [] }),
  routeDecision: Annotation<"complete" | "ask" | "handoff" | "unclear">({
    reducer: (_, b) => b,
    default: () => "unclear",
  }),
  askCount: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
  finalResponse: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
});

// P0：槽位格式校验（只校验格式，不校验业务规则）
// const SLOT_FORMAT: Record<string, z.ZodTypeAny> = {
//   order_id: z.string().regex(/^SO\d{6,}$/, "订单号应为 SO 开头"),
//   charge_amount: z.string().regex(/^\d+(\.\d+)?(\s*(和|,|、)\s*\d+(\.\d+)?)*$/, "金额格式不正确"),
//   refund_reason: z.string().min(2, "退款原因过短"),
// };

// P0：槽位格式校验（只校验格式，不校验业务规则）
export const SLOT_FORMAT: Record<string, z.ZodTypeAny> = {
  order_id: z.string().regex(/^(SO|ORD)[-\s]?\d{6,}$/i, "订单号应为 SO 或 ORD 开头的编号"),
  charge_amount: z.string().regex(/^\d+(\.\d+)?(\s*(和|,|、)\s*\d+(\.\d+)?)*$/, "金额格式不正确"),
  refund_reason: z.string().min(2, "退款原因过短"),
};

// 新增：给 LLM 生成格式纠正话术时用的中文提示，避免访问 zod 内部 _def
export const SLOT_FORMAT_HINTS: Record<string, string> = {
  order_id: "订单号应以 SO 或 ORD 开头，后跟至少 6 位数字，例如 SO20261227",
  charge_amount: "金额应为数字，多个金额用「和」/「,」/「、」分隔，例如 299 和 299",
  refund_reason: "退款原因至少 2 个字",
};

export function validateSlots(
  slots: Record<string, string | null>
): { valid: Record<string, string | null>; invalidFields: string[] } {
  const valid: Record<string, string | null> = {};
  const invalidFields: string[] = [];
  for (const [k, v] of Object.entries(slots)) {
    if (v === null || v === undefined) { valid[k] = null; continue; }
    const schema = SLOT_FORMAT[k];
    if (!schema) { valid[k] = v; continue; }
    const r = schema.safeParse(v);
    if (r.success) valid[k] = v;
    else { valid[k] = null; invalidFields.push(k); }
  }
  return { valid, invalidFields };
}

// export function validateSlots(
//   slots: Record<string, string | null>
// ): { valid: Record<string, string | null>; invalidFields: string[] } {
//   const valid: Record<string, string | null> = {};
//   const invalidFields: string[] = [];
//   for (const [k, v] of Object.entries(slots)) {
//     if (v === null || v === undefined) {
//       valid[k] = null;
//       continue;
//     }
//     const schema = SLOT_FORMAT[k];
//     if (!schema) {
//       valid[k] = v;
//       continue;
//     }
//     const r = schema.safeParse(v);
//     if (r.success) valid[k] = v;
//     else {
//       valid[k] = null;
//       invalidFields.push(k);
//     }
//   }
//   return { valid, invalidFields };
// }
