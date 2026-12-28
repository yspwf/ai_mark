// import { Annotation } from "@langchain/langgraph";
// import { z } from "zod";
// import { HumanMessage, AIMessage } from "@langchain/core/messages";

// export const PROMPT_VERSION = "v11.0.0";
// export const MAX_ASK_COUNT = 3;
// // P1-4：30s → 20s，加速失败反馈
// export const UNDERSTAND_TIMEOUT_MS = 20_000;

// export const INTENT_KEYS = [
//   "order_query", "refund", "logistics", "complaint",
//   "human_handoff", "product_consult", "unclear",
// ] as const;
// export type IntentKey = (typeof INTENT_KEYS)[number];

// export const REQUIRED_SLOTS: Record<string, string[]> = {
//   order_query: ["order_id"],
//   refund: ["order_id", "refund_reason"],
//   logistics: ["order_id"],
//   complaint: ["order_id", "dispute_description", "charge_amount"],
//   human_handoff: [],
//   product_consult: [],
//   unclear: [],
// };

// export const TOOL_INTENTS: string[] = ["order_query", "refund", "logistics", "complaint"];
// // P2：complaint 也走幂等（防止重复建工单）
// export const SIDE_EFFECT_INTENTS: string[] = ["refund", "complaint"];

// // P2：幂等键只用稳定字段，不看自然语言
// export const IDEMPOTENCY_KEY_FIELDS: Record<string, string[]> = {
//   refund: ["order_id"],
//   complaint: ["order_id", "charge_amount"],
// };

// // P1-2：字段中文名，用于校验 ask 时 reply 是否提及缺失字段
// export const FIELD_LABELS: Record<string, string> = {
//   order_id: "订单号",
//   charge_amount: "扣款金额",
//   refund_reason: "退款原因",
//   dispute_description: "问题描述",
//   handoff_reason: "转人工原因",
// };

// export const UnderstandSchema = z.object({
//   intent: z.enum(INTENT_KEYS),
//   reasoning: z.string().describe("简短判断依据，20 字以内"),
//   action_mode: z.enum(["inquiry", "request", "cancel", "other"]).describe(
//     "inquiry=询问；request=要求执行；cancel=明确取消；other=其他"
//   ),
//   continues_pending: z.boolean().describe(
//     "true=延续上一轮意图或回到之前同意图；false=首轮/新话题/新案/明确放弃"
//   ),
//   slots: z.record(z.string(), z.string().nullable()).describe(
//     "只填本轮提取到的字段；未提到的字段不要列，不要填 null"
//   ),
//   missing_fields: z.array(z.string()),
//   route_decision: z.enum(["ask", "complete", "reply", "handoff"]),
//   reply: z.string(),
// });

// export const SupportState = Annotation.Root({
//   messages: Annotation<Array<HumanMessage | AIMessage>>({
//     reducer: (a, b) => a.concat(b),
//     default: () => [],
//   }),
//   threadId: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
//   intent: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
//   reasoning: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),

//   slotsByIntent: Annotation<Record<string, Record<string, string | null>>>({
//     reducer: (a, b) => ({ ...a, ...b }),
//     default: () => ({}),
//   }),

//   missingFields: Annotation<string[]>({ reducer: (_, b) => b, default: () => [] }),
//   routeDecision: Annotation<"ask" | "complete" | "reply" | "handoff" | "unclear">({
//     reducer: (_, b) => b,
//     default: () => "unclear",
//   }),
//   askCount: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),

//   toolResultByIntent: Annotation<Record<string, string>>({
//     reducer: (a, b) => ({ ...a, ...b }),
//     default: () => ({}),
//   }),
//   awaitingConfirmation: Annotation<boolean>({ reducer: (_, b) => b, default: () => false }),

//   // P2：转人工状态（观测用，不阻塞后续处理）
//   handedOff: Annotation<boolean>({ reducer: (_, b) => b, default: () => false }),

//   understandFailStreak: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
// });

// export const SLOT_FORMAT: Record<string, z.ZodTypeAny> = {
//   order_id: z.string().regex(/^(SO|ORD)[-\s]?\d{6,}$/i, "订单号应为 SO 或 ORD 开头的编号"),
//   charge_amount: z.string().regex(/^\d+(\.\d+)?(\s*(和|,|、)\s*\d+(\.\d+)?)*$/, "金额格式不正确"),
//   refund_reason: z.string().min(2, "退款原因过短"),
// };

// export const SLOT_FORMAT_HINTS: Record<string, string> = {
//   order_id: "订单号 SO/ORD 开头 + 6 位数字，可带横线，如 ORD-123456",
//   charge_amount: "金额数字，多个用「和」/「,」分隔，如 299 和 299",
//   refund_reason: "退款原因至少 2 个字",
// };

// // P2：空串转 null
// export function validateSlots(
//   slots: Record<string, string | null>
// ): { valid: Record<string, string | null>; invalidFields: string[] } {
//   const valid: Record<string, string | null> = {};
//   const invalidFields: string[] = [];
//   for (const [k, v] of Object.entries(slots)) {
//     if (v === null || v === undefined || v === "") { valid[k] = null; continue; }
//     const schema = SLOT_FORMAT[k];
//     if (!schema) { valid[k] = v; continue; }
//     const r = schema.safeParse(v);
//     if (r.success) valid[k] = v;
//     else { valid[k] = null; invalidFields.push(k); }
//   }
//   return { valid, invalidFields };
// }

// src/state.ts
import { Annotation, MessagesAnnotation } from "@langchain/langgraph";
import { z } from "zod";

export const PROMPT_VERSION = "v15.2.0";   // v15.1.0 → v15.2.0，标识 UnderstandSchema 修复
export const MAX_ASK_COUNT = 3;
export const UNDERSTAND_TIMEOUT_MS = 20_000;
export const TOOL_TIMEOUT_MS = 8_000;

// ── 意图与字段 ──
export const REQUIRED_SLOTS: Record<string, string[]> = {
  order_query: ["order_id"],
  logistics: ["order_id"],
  refund: ["order_id", "refund_reason"],
  complaint: ["order_id", "dispute_description", "charge_amount"],
  product_consult: [],
  human_handoff: [],
  unclear: [],
};

export const TOOL_INTENTS = ["order_query", "logistics", "refund", "complaint"];
export const SIDE_EFFECT_INTENTS = ["refund", "complaint"];
export const ALLOWED_INTENTS = ["order_query", "refund", "logistics", "complaint", "human_handoff", "product_consult", "unclear"];

export const IDEMPOTENCY_KEY_FIELDS: Record<string, string[]> = {
  refund: ["order_id"],
  complaint: ["order_id", "charge_amount"],
};

export const FIELD_LABELS: Record<string, string> = {
  order_id: "订单号",
  refund_reason: "退款原因",
  dispute_description: "投诉描述",
  charge_amount: "扣款金额",
};

export const INTENT_LABELS: Record<string, string> = {
  order_query: "订单查询",
  logistics: "物流查询",
  refund: "退款",
  complaint: "投诉",
  human_handoff: "转人工",
  product_consult: "商品咨询",
  unclear: "澄清",
};

// ── 字段规则 ──
export const SLOT_RULES: Record<string, { test: (v: string) => boolean; normalize?: (v: string) => string; hint: string }> = {
  order_id: {
    test: (v) => /^(SO|ORD)-?\d{6,8}$/i.test(v.trim()),
    normalize: (v) => {
      const s = v.trim().toUpperCase();
      return s.startsWith("SO") ? s.replace(/^SO-?/, "SO-") : s.replace(/^ORD-?/, "ORD-");
    },
    hint: "订单号格式是 SO- 或 ORD- 加 6-8 位数字，例如 ORD-123456",
  },
  refund_reason: { test: (v) => v.trim().length >= 2, hint: "请简单说一下退款原因（不少于 2 个字）" },
  dispute_description: { test: (v) => v.trim().length >= 5, hint: "请描述一下具体争议情况（不少于 5 个字）" },
  charge_amount: {
    test: (v) => /^\d+(\.\d+)?([和,，、及]\d+(\.\d+)?)*元?$/.test(v.replace(/\s+/g, "")),
    normalize: (v) => v.replace(/\s+/g, "").replace(/元$/, ""),
    hint: "扣款金额请填数字，多笔用逗号分隔，例如 30 或 30,59",
  },
};

export const SLOT_FORMAT_HINTS: Record<string, string> = Object.fromEntries(Object.entries(SLOT_RULES).map(([k, r]) => [k, r.hint]));

export function validateSlots(raw: Record<string, unknown>): { valid: Record<string, string | null>; invalidFields: string[] } {
  const valid: Record<string, string | null> = {};
  const invalidFields: string[] = [];
  for (const [k, v] of Object.entries(raw ?? {})) {
    const rule = SLOT_RULES[k];
    if (!rule) continue;
    if (v === null || v === undefined || v === "") { valid[k] = null; continue; }
    const s = typeof v === "number" ? String(v) : String(v).trim();
    if (s === "") { valid[k] = null; continue; }
    if (rule.test(s)) valid[k] = rule.normalize ? rule.normalize(s) : s;
    else { valid[k] = null; invalidFields.push(k); }
  }
  return { valid, invalidFields };
}

// ============================================================
// v15.2.0 修复：除 intent / route_decision 外全部 optional
// v15.0.0 把 reasoning 等字段改回必填，导致 LLM 漏一个字段就 zod 失败
// ——v11 曾经修过这个（v11 的 Schema 全 optional），v15 重构时丢了
// ============================================================
export const UnderstandSchema = z.object({
  // 只有这两个是业务核心，必填
  intent: z.enum(["order_query", "refund", "logistics", "complaint", "human_handoff", "product_consult", "unclear"]),
  route_decision: z.enum(["ask", "complete", "reply", "handoff"]),

  // 以下全部 optional —— LLM 漏了就用默认值，不阻塞整个 understand
  action_mode: z.enum(["inquiry", "request", "cancel", "other"]).optional(),
  continues_pending: z.boolean().optional(),
  slots: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).optional(),
  reasoning: z.string().describe("一句话说明判断依据，20 字以内").optional(),
  reply: z.string().describe("要回复用户的口语化文本；complete 时留空").optional(),
});

// ── 图状态 ──
const mergeReducer = <T extends Record<string, any>>(a: T = {} as T, b: Partial<T> = {}) => ({ ...a, ...b });

export const SupportState = Annotation.Root({
  threadId: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  messages: MessagesAnnotation.spec.messages,
  intent: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  reasoning: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  slotsByIntent: Annotation<Record<string, Record<string, string | null>>>({ reducer: mergeReducer, default: () => ({}) }),
  missingFields: Annotation<string[]>({ reducer: (_, b) => b, default: () => [] }),
  routeDecision: Annotation<"ask" | "complete" | "reply" | "handoff" | "unclear">({ reducer: (_, b) => b, default: () => "unclear" }),
  askCount: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
  awaitingConfirmation: Annotation<boolean>({ reducer: (_, b) => b, default: () => false }),
  handedOffCases: Annotation<Record<string, string | null | undefined>>({ reducer: mergeReducer, default: () => ({}) }),
  understandFailStreak: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
  toolResultByIntent: Annotation<Record<string, string>>({ reducer: mergeReducer, default: () => ({}) }),
});