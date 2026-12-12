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

/** 通用咨询回答：同时判断是否需要结合具体订单才能回答 */
export const generalAnswerTool = {
  name: "general_answer",
  description:
    "回答用户的通用物流/售后政策咨询，并判断该问题是否需要结合具体订单进一步查询。纯政策类问题 needsOrder=false；只有问题必须依赖具体订单的实时状态才能回答时才设为 true。",
  schema: z.object({
    answer: z.string(),
    needsOrder: z.boolean(),
  }),
};
