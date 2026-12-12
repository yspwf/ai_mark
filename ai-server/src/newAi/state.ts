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

type CSFields = {
  messages: typeof MessagesValue;
  intents: z.ZodDefault<z.ZodArray<z.ZodObject<{
    intent: typeof IntentEnum;
    confidence: z.ZodNumber;
    reason: z.ZodString;
  }>>>;
  activeIntent: z.ZodOptional<typeof IntentEnum>;
  activeConfidence: z.ZodOptional<z.ZodNumber>;
  deferredIntents: z.ZodDefault<z.ZodArray<typeof IntentEnum>>;
  intentCursor: z.ZodDefault<z.ZodNumber>;
  orderId: z.ZodOptional<z.ZodString>;
  orderData: z.ZodOptional<z.ZodObject<{
    orderId: z.ZodString;
    status: z.ZodString;
    logistics: z.ZodString;
    eta: z.ZodString;
  }>>;
  generalAnswer: z.ZodOptional<z.ZodString>;
  clarificationQuestion: z.ZodOptional<z.ZodString>;
  clarificationFields: z.ZodDefault<z.ZodArray<z.ZodString>>;
  nextStep: z.ZodOptional<z.ZodEnum<{ order_agent: 'order_agent'; classify: 'classify' }>>;
  clarifyRounds: z.ZodDefault<z.ZodNumber>;
  handoffReason: z.ZodOptional<z.ZodString>;
};

export const CSState: StateSchema<CSFields> = new StateSchema({
  messages: MessagesValue, // MessagesValue 自动追加，适合多轮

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

  // ── 通用咨询回答缓存（interrupt 拆分后使用） ──
  generalAnswer: z.string().optional(),
  clarificationQuestion: z.string().optional(),
  clarificationFields: z.array(z.string()).default([]),
  nextStep: z.enum(['order_agent', 'classify']).optional(),

  // ── 澄清计数 / 转人工原因 ──
  clarifyRounds: z.number().default(0),
  handoffReason: z.string().optional(),
});

export type CSStateType = typeof CSState.State;
