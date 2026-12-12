import { z } from "zod";

/** 多标签分类：返回 intents 数组，按模型认为的主次排列 */
export const classifyTool = {
  name: "classify_intent",
  description:
    "对用户输入做多标签意图分类。一条输入可能同时包含多个意图，按主次返回。",
  schema: z.object({
    intents: z
      .array(
        z.object({
          intent: z.enum([
            "business_specific",
            "business_general",
            "greeting",
            "non_business",
            "ambiguous",
          ]),
          confidence: z.number().min(0).max(1),
          reason: z.string(),
        })
      )
      .min(1),
  }),
};

export const queryOrderTool = {
  name: "query_order",
  description: "查询订单实时状态。仅在 orderId 完整且无歧义时调用。",
  schema: z.object({
    orderId: z.string(),
    ambiguity: z.string(),
    confidence: z.number().min(0).max(1),
  }),
};

export const askClarificationTool = {
  name: "ask_clarification",
  description: "当必要参数缺失、模糊或存在歧义时向用户提问。",
  schema: z.object({
    question: z.string(),
    missingFields: z.array(z.string()),
  }),
};