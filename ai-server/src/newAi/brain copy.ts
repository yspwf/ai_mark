// import { SystemMessage, type BaseMessage } from "@langchain/core/messages";
// import { z } from "zod";
// import { type TurnUnderstandingType } from "./state";
// import type { OrderResult } from "./order-repository";

// /** ★ 传给大脑的"账本"：程序只记账，大脑拿到账本自己决定怎么表达 */
// export interface UnderstandContext {
//   awaiting: "order_id" | null;
//   queryPaused: boolean;
//   clarifyRounds: number;
//   offTopicCount: number;
//   frustratedCount: number;
//   declineCount: number;
// }

// export interface BrainDeps {
//   understand: (
//     history: BaseMessage[],
//     ctx: UnderstandContext
//   ) => Promise<TurnUnderstandingType>;
//   compose: (
//     history: BaseMessage[],
//     instruction: string,
//     facts?: Record<string, string>
//   ) => Promise<string>;
//   findOrder: (orderId: string) => Promise<OrderResult>;
// }

// const CAPABILITIES = `系统当前能力（除此之外一律无法提供）：
// - 根据用户提供的订单号查询订单状态（目前为模拟数据）
// - 一般性咨询解答（不承诺物流时效、赔付结果、退货资格）

// 系统明确做不到（对应用户请求应判为 unsupported）：
// - 查询天气、联系配送员、修改配送地址或时间
// - 查询商品库存
// - 列出/统计用户的全部订单或"上一个订单"
// - 转接人工客服（人工尚未接入）`;

// const UNDERSTAND_PROMPT = `你是客服系统的意图理解模块。根据对话历史和当前系统状态，理解用户最新一条消息的意图。

// 关键原则：
// 1. 用户意图会随时变化。本轮可能同时包含多个意图，全部列出，主意图在前。
// 2. "找不到订单号""忘了单号""订单号丢了"等订单号困难统一归为 order_help。
// 3. 用户给出订单号（任何格式）时标 provide_order_id，原文放入 orderIdCandidate，不要改写。
// 4. 用户请求系统做不到的事（见能力清单）时判 unsupported。
// 5. 用户表达不满、失望、讽刺或辱骂时判 frustrated；语气强硬地提出要求（即使话题涉及配送/订单）也算 frustrated。
//    例："你是不是傻逼？什么都不会" → frustrated；
//    例："我不管，必须准时送达" → frustrated（强硬抱怨，不是 query_order）；
//    例："上刀山，下火海也要送到" → frustrated（情绪宣泄，不是 unsupported）。
// 6. 用户询问"你能做什么/会什么"时判 capabilities。
// 7. 只有真正无法判断（如无意义乱码）时才用 unclear。
// 8. 只输出结构化结果，不生成回复。

// ${CAPABILITIES}`;

// export function createRealBrain(llm: {
//   withStructuredOutput: (
//     schema: z.ZodType
//   ) => { invoke: (m: BaseMessage[]) => Promise<unknown> };
//   invoke: (m: BaseMessage[]) => Promise<{ content: unknown }>;
// }): BrainDeps {
//   const understander = llm.withStructuredOutput(
//     z.object({
//       intents: z.array(z.string()),
//       orderIdCandidate: z.string().optional(),
//       summary: z.string(),
//     })
//   );

//   const ALLOWED_INTENTS = new Set([
//     "query_order",
//     "provide_order_id",
//     "order_help",
//     "new_question",
//     "continue_order",
//     "cancel",
//     "handoff",
//     "greeting",
//     "unsupported",
//     "frustrated",
//     "capabilities",
//     "unclear",
//   ]);

//   return {
//     async understand(history, ctx) {
//       const stateDesc = ctx.awaiting
//         ? `系统状态：正在等待用户提供订单号（原查询${ctx.queryPaused ? "已暂停" : "进行中"}）。`
//         : "系统状态：无进行中的查询。";
//       const counterDesc = `会话计数：连续未理解 ${ctx.clarifyRounds} 次；连续换话题 ${ctx.offTopicCount} 次；用户连续不满 ${ctx.frustratedCount} 次；能力外请求已被拒绝 ${ctx.declineCount} 次。`;
//       const result = (await understander.invoke([
//         new SystemMessage(UNDERSTAND_PROMPT),
//         new SystemMessage(stateDesc),
//         new SystemMessage(counterDesc),
//         ...history,
//       ])) as { intents: string[]; orderIdCandidate?: string; summary: string };
//       const intents = result.intents.filter((i) => ALLOWED_INTENTS.has(i));
//       return {
//         intents: (intents.length > 0
//           ? intents
//           : ["unclear"]) as TurnUnderstandingType["intents"],
//         orderIdCandidate: result.orderIdCandidate,
//         summary: result.summary,
//       };
//     },

//     async compose(history, instruction, facts) {
//       const factBlock = facts
//         ? `\n【可以引用的事实，只能使用这些内容，禁止编造其他事实】\n${Object.entries(facts)
//             .map(([k, v]) => `- ${k}: ${v}`)
//             .join("\n")}`
//         : "";
//       const resp = await llm.invoke([
//         new SystemMessage(
//           `你是电商客服。根据指令生成一条简洁、自然的中文回复（不超过 80 字）。
// 规则：
// - 只能陈述"事实"区块给出的信息；没有给出的物流节点、时效、赔付、退货资格一律不做承诺。
// - 订单数据来自模拟系统时，回复开头必须带【模拟数据】。
// - 不要重复"已经说过的话"区块中的原话。
// - 不知道或做不到的事直接说明，不假装可以操作。${factBlock}`
//         ),
//         new SystemMessage(`本轮指令：${instruction}`),
//         ...history,
//       ]);
//       return typeof resp.content === "string" ? resp.content : String(resp.content);
//     },

//     findOrder: async (orderId) => {
//       const { findOrder } = await import("./order-repository");
//       return findOrder(orderId);
//     },
//   };
// }



import { SystemMessage, type BaseMessage } from "@langchain/core/messages";
import { z } from "zod";
import { type TurnUnderstandingType } from "./state";
import type { OrderResult } from "./order-repository";

/** 传给大脑的"账本"：程序只记账，大脑拿到账本自己决定怎么表达 */
export interface UnderstandContext {
  awaiting: "order_id" | null;
  queryPaused: boolean;
  clarifyRounds: number;
  offTopicCount: number;
  frustratedCount: number;
  declineCount: number;
}

export interface BrainDeps {
  understand: (
    history: BaseMessage[],
    ctx: UnderstandContext
  ) => Promise<TurnUnderstandingType>;
  compose: (
    history: BaseMessage[],
    instruction: string,
    facts?: Record<string, string>
  ) => Promise<string>;
  findOrder: (orderId: string) => Promise<OrderResult>;
}

/**
 * ★ 改动 1：能力清单补上"退单"边界。
 * 之前"办理退单"没写进做不到清单，导致"我要退单"在
 * unsupported（要求代办）和 new_question（咨询政策）之间靠模型推断。
 * 现在写死：代办 → unsupported；政策解答 → new_question。
 */
const CAPABILITIES = `系统当前能力（除此之外一律无法提供）：
- 根据用户提供的订单号查询订单状态（目前为模拟数据）
- 一般性咨询解答（不承诺物流时效、赔付结果、退货资格）

系统明确做不到（对应用户请求应判为 unsupported）：
- 查询天气、联系配送员、修改配送地址或时间
- 查询商品库存
- 列出/统计用户的全部订单或"上一个订单"
- 办理退单/退货/退款申请（只能做一般性政策解答，不能承诺退货资格，不能代办提交）
- 转接人工客服（人工尚未接入）`;

/**
 * ★ 改动 2：frustrated 加 few-shot，堵住"抱怨配送 + 强硬要求"
 *   被判成 query_order/unsupported 导致 frustratedCount 计数链断裂的问题。
 * ★ 改动 3：capabilities 加例句，让"你能处理哪些业务/会什么"
 *   这类问法稳定归到 capabilities，不落到 unclear/unsupported。
 */
const UNDERSTAND_PROMPT = `你是客服系统的意图理解模块。根据对话历史和当前系统状态，理解用户最新一条消息的意图。

关键原则：
1. 用户意图会随时变化。本轮可能同时包含多个意图，全部列出，主意图在前。
2. "找不到订单号""忘了单号""订单号丢了"等订单号困难统一归为 order_help。
   例："订单号丢了" → order_help；"单号在哪看" → order_help。
3. 用户给出订单号（任何格式）时必须标 provide_order_id，原文放入 orderIdCandidate，不要改写。
   例："56546156165" → provide_order_id，orderIdCandidate="56546156165"。
   例："订单ORD-133456到了吗" → 同时标 query_order 和 provide_order_id（含订单号的消息两个意图都要标）。
4. 用户请求系统做不到的事（见能力清单）时判 unsupported。
   例："我要退单"（要求代办）→ unsupported；"我有多少订单" → unsupported。
   注意区分："退单怎么操作/能退吗"（咨询政策）→ new_question，不是 unsupported。
5. 用户表达不满、失望、讽刺或辱骂时判 frustrated；语气强硬地提出要求时，即使话题涉及配送或订单，也算 frustrated。
   例："你是不是傻逼？什么都不会" → frustrated；
   例："我不管，必须准时送达" → frustrated（强硬抱怨，不是 query_order，也不是 unsupported）；
   例："上刀山，下火海也要送到" → frustrated（情绪宣泄）。
6. 用户询问"你能做什么/会什么/能处理哪些业务"时判 capabilities。
   例："你现在能处理的业务类型是哪些？" → capabilities。
7. 只有真正无法判断（如无意义乱码）时才用 unclear。
8. 只输出结构化结果，不生成回复。

${CAPABILITIES}`;

export function createRealBrain(llm: {
  withStructuredOutput: (
    schema: z.ZodType
  ) => { invoke: (m: BaseMessage[]) => Promise<unknown> };
  invoke: (m: BaseMessage[]) => Promise<{ content: unknown }>;
}): BrainDeps {
  const understander = llm.withStructuredOutput(
    z.object({
      intents: z.array(z.string()),
      orderIdCandidate: z.string().optional(),
      summary: z.string(),
    })
  );

  const ALLOWED_INTENTS = new Set([
    "query_order",
    "provide_order_id",
    "order_help",
    "new_question",
    "continue_order",
    "cancel",
    "handoff",
    "greeting",
    "unsupported",
    "frustrated",
    "capabilities",
    "unclear",
  ]);

  return {
    async understand(history, ctx) {
      const stateDesc = ctx.awaiting
        ? `系统状态：正在等待用户提供订单号（原查询${ctx.queryPaused ? "已暂停" : "进行中"}）。`
        : "系统状态：无进行中的查询。";
      const counterDesc = `会话计数：连续未理解 ${ctx.clarifyRounds} 次；连续换话题 ${ctx.offTopicCount} 次；用户连续不满 ${ctx.frustratedCount} 次；能力外请求已被拒绝 ${ctx.declineCount} 次。`;
      const result = (await understander.invoke([
        new SystemMessage(UNDERSTAND_PROMPT),
        new SystemMessage(stateDesc),
        new SystemMessage(counterDesc),
        ...history,
      ])) as { intents: string[]; orderIdCandidate?: string; summary: string };
      const intents = result.intents.filter((i) => ALLOWED_INTENTS.has(i));
      return {
        intents: (intents.length > 0
          ? intents
          : ["unclear"]) as TurnUnderstandingType["intents"],
        orderIdCandidate: result.orderIdCandidate,
        summary: result.summary,
      };
    },

    async compose(history, instruction, facts) {
      const factBlock = facts
        ? `\n【可以引用的事实，只能使用这些内容，禁止编造其他事实】\n${Object.entries(facts)
            .map(([k, v]) => `- ${k}: ${v}`)
            .join("\n")}`
        : "";
      const resp = await llm.invoke([
        new SystemMessage(
          `你是电商客服。根据指令生成一条简洁、自然的中文回复（不超过 80 字）。
规则：
- 只能陈述"事实"区块给出的信息；没有给出的物流节点、时效、赔付、退货资格一律不做承诺。
- 订单数据来自模拟系统时，回复开头必须带【模拟数据】。
- 不要重复"已经说过的话"区块中的原话。
- 不知道或做不到的事直接说明，不假装可以操作。${factBlock}
- 只有"事实"区块给出订单信息时才能陈述订单状态；事实区块没有订单数据时，禁止声称已查询或描述任何查询结果。`
        ),
        new SystemMessage(`本轮指令：${instruction}`),
        ...history,
      ]);
      return typeof resp.content === "string" ? resp.content : String(resp.content);
    },

    findOrder: async (orderId) => {
      const { findOrder } = await import("./order-repository");
      return findOrder(orderId);
    },
  };
}
