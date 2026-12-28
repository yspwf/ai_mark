import { Annotation } from "@langchain/langgraph";
import { z } from "zod";
import { HumanMessage, AIMessage } from "@langchain/core/messages";

export const PROMPT_VERSION = "v5.0.0";
export const MAX_ASK_COUNT = 3;
export const UNDERSTAND_TIMEOUT_MS = 60_000;

// 意图 → 节点契约（用于 prompt、日志校验，不用于路由）
export const INTENT_TO_NODE = {
  order_query: "slotCheck",
  refund: "slotCheck",
  logistics: "slotCheck",
  complaint: "slotCheck",
  human_handoff: "slotCheck",
  product_consult: "finalize",
  unclear: "clarify",
} as const;

export type IntentKey = keyof typeof INTENT_TO_NODE;
export const INTENT_KEYS = Object.keys(INTENT_TO_NODE) as [IntentKey, ...IntentKey[]];

export const REQUIRED_SLOTS: Record<string, string[]> = {
  order_query: ["order_id"],
  refund: ["order_id", "refund_reason"],
  logistics: ["order_id"],
  complaint: ["order_id", "dispute_description", "charge_amount"],
  human_handoff: [],          // 用户主动转人工，不追问原因，直接转
  product_consult: [],
  unclear: [],
};

// 需要走工具的意图
export const TOOL_INTENTS: string[] = ["order_query", "refund", "logistics", "complaint"];

// 有执行副作用的意图白名单：inquiry 时强制走 reply，不执行工具
export const SIDE_EFFECT_INTENTS: string[] = ["refund"];

// 合并后的结构化 Schema：一次调用输出所有决策
export const UnderstandSchema = z.object({
  intent: z.enum(INTENT_KEYS),
//   reasoning: z.string().describe("简要说明为什么选这个意图"),
  reasoning: z.string().describe("简短说明判断依据，控制在 20 字以内"),
  action_mode: z.enum(["inquiry", "request", "other"]).describe(
    "inquiry=用户在询问可行性/政策,如能不能退、可以退吗、能退吗；" +
    "request=用户明确要求执行, 如我要退款、帮我退、申请退款；" +
    "other=与执行决策无关, 如查询、投诉登记、商品咨询、澄清等"
  ),
  slots: z.record(z.string(), z.string().nullable()).describe("从本轮提取到的字段，未提到的为 null"),
  missing_fields: z.array(z.string()).describe("必采但本轮未提供的字段"),
  route_decision: z.enum(["ask", "complete", "reply", "handoff"]).describe(
    "ask=追问, complete=字段齐全调工具, reply=直接回复(咨询/澄清), handoff=转人工"
  ),
  reply: z.string().describe("ask 时为追问话术，reply 时为正式回复，complete/handoff 时留空"),
});

export const SupportState = Annotation.Root({
  messages: Annotation<Array<HumanMessage | AIMessage>>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
  threadId: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  intent: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  reasoning: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  slots: Annotation<Record<string, string | null>>({
    // reducer: (a, b) => ({ ...a, ...b }),
    reducer: (_, b) => b,
    default: () => ({}),
  }),
  missingFields: Annotation<string[]>({ reducer: (_, b) => b, default: () => [] }),
  routeDecision: Annotation<"ask" | "complete" | "reply" | "handoff" | "unclear">({
    reducer: (_, b) => b,
    default: () => "unclear",
  }),
  askCount: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
  toolResult: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  // ↓ 新增：跨轮等待确认状态（inquiry 后置 true，request 后清 false）
  awaitingConfirmation: Annotation<boolean>({
    reducer: (_, b) => b,
    default: () => false,
  }),
});

export const SLOT_FORMAT: Record<string, z.ZodTypeAny> = {
  order_id: z.string().regex(/^(SO|ORD)[-\s]?\d{6,}$/i, "订单号应为 SO 或 ORD 开头的编号"),
  charge_amount: z.string().regex(/^\d+(\.\d+)?(\s*(和|,|、)\s*\d+(\.\d+)?)*$/, "金额格式不正确"),
  refund_reason: z.string().min(2, "退款原因过短"),
};

export const SLOT_FORMAT_HINTS: Record<string, string> = {
  order_id: "订单号应以 SO 或 ORD 开头，后跟至少 6 位数字，可带横线或空格，例如 SO20261227 / ORD-123456",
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

// import { Annotation } from "@langchain/langgraph";
// import { z } from "zod";
// import { HumanMessage, AIMessage } from "@langchain/core/messages";

// export const PROMPT_VERSION = "v2.0.0";
// export const MAX_ASK_COUNT = 3;

// export const INTENT_TO_NODE = {
//   order_query: "slotCheck",
//   refund: "slotCheck",
//   logistics: "slotCheck",
//   complaint: "slotCheck",
//   human_handoff: "slotCheck",
//   product_consult: "finalize",
//   unclear: "clarify",
// } as const;

// export type IntentKey = keyof typeof INTENT_TO_NODE;
// export type NextNode = (typeof INTENT_TO_NODE)[IntentKey];
// export const INTENT_KEYS = Object.keys(INTENT_TO_NODE) as [IntentKey, ...IntentKey[]];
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

// export const IntentSchema = z.object({
//   intent: z.enum(INTENT_KEYS),
//   next_node: z.enum(NEXT_NODE_KEYS),
//   reasoning: z.string(),
// });

// // 删掉了 field_sources —— schema 回到最短
// export const SlotCheckSchema = z.object({
//   slots: z.record(z.string(), z.string().nullable()),
//   missing_fields: z.array(z.string()),
//   route_decision: z.enum(["complete", "ask", "handoff"]),
//   follow_up_question: z.string().nullable(),
// });

// export const SupportState = Annotation.Root({
//   messages: Annotation<Array<HumanMessage | AIMessage>>({
//     reducer: (a, b) => a.concat(b),
//     default: () => [],
//   }),
//   threadId: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
//   intent: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
//   nextNode: Annotation<NextNode>({ reducer: (_, b) => b, default: () => "clarify" }),
//   reasoning: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
//   slots: Annotation<Record<string, string | null>>({
//     reducer: (a, b) => ({ ...a, ...b }),
//     default: () => ({}),
//   }),
//   missingFields: Annotation<string[]>({ reducer: (_, b) => b, default: () => [] }),
//   routeDecision: Annotation<"complete" | "ask" | "handoff" | "unclear">({
//     reducer: (_, b) => b,
//     default: () => "unclear",
//   }),
//   askCount: Annotation<number>({ reducer: (_, b) => b, default: () => 0 }),
//   // 工具结果传递通道（finalizeNode 用），不再是"最终回复"
//   toolResult: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
// });

// export const SLOT_FORMAT: Record<string, z.ZodTypeAny> = {
//   order_id: z.string().regex(/^(SO|ORD)[-\s]?\d{6,}$/i, "订单号应为 SO 或 ORD 开头的编号"),
//   charge_amount: z.string().regex(/^\d+(\.\d+)?(\s*(和|,|、)\s*\d+(\.\d+)?)*$/, "金额格式不正确"),
//   refund_reason: z.string().min(2, "退款原因过短"),
// };

// // 格式提示：直接放进 slotCheck prompt 让 LLM 自己判断，同时代码兜底时用
// export const SLOT_FORMAT_HINTS: Record<string, string> = {
//   order_id: "订单号应以 SO 或 ORD 开头，后跟至少 6 位数字，例如 SO20261227",
//   charge_amount: "金额应为数字，多个金额用「和」/「,」/「、」分隔，例如 299 和 299",
//   refund_reason: "退款原因至少 2 个字",
// };

// export function validateSlots(
//   slots: Record<string, string | null>
// ): { valid: Record<string, string | null>; invalidFields: string[] } {
//   const valid: Record<string, string | null> = {};
//   const invalidFields: string[] = [];
//   for (const [k, v] of Object.entries(slots)) {
//     if (v === null || v === undefined) { valid[k] = null; continue; }
//     const schema = SLOT_FORMAT[k];
//     if (!schema) { valid[k] = v; continue; }
//     const r = schema.safeParse(v);
//     if (r.success) valid[k] = v;
//     else { valid[k] = null; invalidFields.push(k); }
//   }
//   return { valid, invalidFields };
// }