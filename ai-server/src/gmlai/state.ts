// import { StateSchema, MessagesValue } from "@langchain/langgraph";
// import * as z from "zod";

// export const IntentEnum = z.enum([
//   "business_specific",
//   "business_general",
//   "greeting",
//   "non_business",
//   "ambiguous",
//   "system_control",
// ]);
// export type Intent = z.infer<typeof IntentEnum>;

// type CSFields = {
//   messages: typeof MessagesValue;
//   intents: z.ZodDefault<
//     z.ZodArray<
//       z.ZodObject<{
//         intent: typeof IntentEnum;
//         confidence: z.ZodNumber;
//         reason: z.ZodString;
//       }>
//     >
//   >;
//   activeIntent: z.ZodOptional<typeof IntentEnum>;
//   activeConfidence: z.ZodOptional<z.ZodNumber>;
//   /** 当前 activeIntent 是否来自 deferred 队列（是则跳过阈值判断） */
//   isDeferred: z.ZodDefault<z.ZodBoolean>;
//   deferredIntents: z.ZodDefault<z.ZodArray<typeof IntentEnum>>;
//   intentCursor: z.ZodDefault<z.ZodNumber>;
//   orderId: z.ZodOptional<z.ZodString>;
//   orderData: z.ZodOptional<
//     z.ZodObject<{
//       orderId: z.ZodString;
//       status: z.ZodString;
//       logistics: z.ZodString;
//       eta: z.ZodString;
//     }>
//   >;
//   generalAnswer: z.ZodOptional<z.ZodString>;
//   clarificationQuestion: z.ZodOptional<z.ZodString>;
//   clarificationFields: z.ZodDefault<z.ZodArray<z.ZodString>>;
//   nextStep: z.ZodOptional<z.ZodEnum<{ order_agent: "order_agent"; classify: "classify" }>>;
//   /** 订单澄清轮次（enterClarify / awaitClarification 内部使用） */
//   clarifyRounds: z.ZodDefault<z.ZodNumber>;
//   /** 模糊澄清轮次（ambiguous 节点跨 turn 计数，与 clarifyRounds 分离） */
//   ambiguousRounds: z.ZodDefault<z.ZodNumber>;
//   handoffReason: z.ZodOptional<z.ZodString>;
// };

// export const CSState: StateSchema<CSFields> = new StateSchema({
//   messages: MessagesValue, // MessagesValue 自动追加，适合多轮

//   // ── 多标签分类结果 ──
//   intents: z
//     .array(
//       z.object({
//         intent: IntentEnum,
//         confidence: z.number(),
//         reason: z.string(),
//       })
//     )
//     .default([]),

//   // ── 当前执行的主意图 ──
//   activeIntent: IntentEnum.optional(),
//   activeConfidence: z.number().optional(),
//   isDeferred: z.boolean().default(false),

//   // ── 多标签兜底：次要意图队列 + 串行游标 ──
//   deferredIntents: z.array(IntentEnum).default([]),
//   intentCursor: z.number().default(0),

//   // ── 订单上下文 ──
//   orderId: z.string().optional(),
//   orderData: z
//     .object({
//       orderId: z.string(),
//       status: z.string(),
//       logistics: z.string(),
//       eta: z.string(),
//     })
//     .optional(),

//   // ── 通用咨询回答缓存（interrupt 拆分后使用） ──
//   generalAnswer: z.string().optional(),
//   clarificationQuestion: z.string().optional(),
//   clarificationFields: z.array(z.string()).default([]),
//   nextStep: z.enum(["order_agent", "classify"]).optional(),

//   // ── 澄清计数 / 转人工原因 ──
//   clarifyRounds: z.number().default(0),
//   ambiguousRounds: z.number().default(0),
//   handoffReason: z.string().optional(),
// });

// export type CSStateType = typeof CSState.State;




import { StateSchema, MessagesValue } from "@langchain/langgraph";
import * as z from "zod";

export const IntentEnum = z.enum([
  "business_specific",
  "business_general",
  "greeting",
  "non_business",
  "ambiguous",
  "system_control",
]);
export type Intent = z.infer<typeof IntentEnum>;

/**
 * nextStep 的合法去向。
 * P0-2 修复：每个节点的每个终止分支都必须显式声明去向，
 * 不再依赖"字段被清空后落到 classify 兜底"的隐式行为。
 */
export const NextStepEnum = z.enum([
  "order_agent",
  "classify",
  "deferred_gate",
  "review",
]);

type CSFields = {
  messages: typeof MessagesValue;
  intents: z.ZodDefault<
    z.ZodArray<
      z.ZodObject<{
        intent: typeof IntentEnum;
        confidence: z.ZodNumber;
        reason: z.ZodString;
      }>
    >
  >;
  activeIntent: z.ZodOptional<typeof IntentEnum>;
  activeConfidence: z.ZodOptional<z.ZodNumber>;
  /** 当前 activeIntent 是否来自 deferred 队列（是则跳过阈值判断） */
  isDeferred: z.ZodDefault<z.ZodBoolean>;
  deferredIntents: z.ZodDefault<z.ZodArray<typeof IntentEnum>>;
  intentCursor: z.ZodDefault<z.ZodNumber>;
  orderId: z.ZodOptional<z.ZodString>;
  orderData: z.ZodOptional<
    z.ZodObject<{
      orderId: z.ZodString;
      status: z.ZodString;
      logistics: z.ZodString;
      eta: z.ZodString;
    }>
  >;
  /** 通用咨询回答缓存。P0-3 修复：用完必须置 null（显式值），不能依赖 undefined 清空 */
  generalAnswer: z.ZodNullable<z.ZodString>;
  clarificationQuestion: z.ZodOptional<z.ZodString>;
  clarificationFields: z.ZodDefault<z.ZodArray<z.ZodString>>;
  clarificationInput: z.ZodOptional<z.ZodString>;
  clarificationAction: z.ZodOptional<z.ZodEnum<{ wait: 'wait'; order_agent: 'order_agent'; handoff: 'handoff'; done: 'done' }>>;
  clarificationMode: z.ZodDefault<z.ZodEnum<{ order: 'order'; offer_handoff: 'offer_handoff'; offer_continue: 'offer_continue' }>>;
  /** 各节点终止分支的显式去向 */
  nextStep: z.ZodOptional<typeof NextStepEnum>;
  /** 订单澄清轮次（enterClarify / awaitClarification 内部使用） */
  clarifyRounds: z.ZodDefault<z.ZodNumber>;
  /** 模糊澄清轮次（ambiguous 节点跨 turn 计数，与 clarifyRounds 分离） */
  ambiguousRounds: z.ZodDefault<z.ZodNumber>;
  handoffReason: z.ZodOptional<z.ZodString>;
};

export const CSState = new StateSchema<CSFields>({
  messages: MessagesValue,

  // ── 多标签分类结果 ──
  intents: z
    .array(
      z.object({
        intent: IntentEnum,
        confidence: z.number(),
        reason: z.string(),
      })
    )
    .default([]),

  // ── 当前执行的主意图 ──
  activeIntent: IntentEnum.optional(),
  activeConfidence: z.number().optional(),
  isDeferred: z.boolean().default(false),

  // ── 多标签兜底：次要意图队列 + 串行游标 ──
  deferredIntents: z.array(IntentEnum).default([]),
  intentCursor: z.number().default(0),

  // ── 订单上下文 ──
  orderId: z.string().optional(),
  orderData: z
    .object({
      orderId: z.string(),
      status: z.string(),
      logistics: z.string(),
      eta: z.string(),
    })
    .optional(),

  // ── 通用咨询回答缓存（interrupt 拆分后使用）──
  generalAnswer: z.string().nullable(),

  clarificationQuestion: z.string().optional(),
  clarificationFields: z.array(z.string()).default([]),
  clarificationInput: z.string().optional(),
  clarificationAction: z.enum(['wait', 'order_agent', 'handoff', 'done']).optional(),
  clarificationMode: z.enum(['order', 'offer_handoff', 'offer_continue']).default('order'),

  // ── 终止分支的显式去向 ──
  nextStep: NextStepEnum.optional(),

  // ── 澄清计数 / 转人工原因 ──
  clarifyRounds: z.number().default(0),
  ambiguousRounds: z.number().default(0),
  handoffReason: z.string().optional(),
});

export type CSStateType = typeof CSState.State;
