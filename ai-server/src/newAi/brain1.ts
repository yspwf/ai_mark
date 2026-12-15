// import {
//   AIMessage,
//   SystemMessage,
//   ToolMessage,
//   type BaseMessage,
// } from "@langchain/core/messages";
// import type { StructuredTool } from "@langchain/core/tools";
// import { z } from "zod";
// import { CONFIG } from "./config";
// import { type TurnUnderstandingType } from "./state";
// import type { OrderResult } from "./order-repository";
// import type { ChatOpenAI } from "@langchain/openai";

// /** 传给大脑的"账本"：程序只记账，大脑拿到账本自己决定怎么表达 */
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
//   /** ★ 工具循环：返回本轮新增的消息（含 ToolMessage 和最终回复） */
//   agentLoop: (history: BaseMessage[], tools: StructuredTool[]) => Promise<BaseMessage[]>;
// }

// /**
//  * ★ 剥掉工具中间消息（ToolMessage、带 tool_calls 的 AIMessage）。
//  * 不过滤的话，工具通道跑完一轮后，understand/compose 会把工具消息
//  * 原样喂给 OpenAI 兼容 API，直接报消息格式错。
//  */
// export function dialogue(messages: BaseMessage[]): BaseMessage[] {
//   return messages.filter(
//     (m) =>
//       m.getType() !== "tool" &&
//       !(m.getType() === "ai" && (m as AIMessage).tool_calls?.length)
//   );
// }

// /** 能力清单（★ 补上两个工具能力，否则物流请求会被判成 unsupported） */
// const CAPABILITIES = `系统当前能力（除此之外一律无法提供）：
// - 根据用户提供的订单号查询订单状态（目前为模拟数据）
// - 根据订单号查询物流轨迹和当前位置（模拟数据）
// - 查询退换货政策（模拟数据）
// - 一般性咨询解答（不承诺物流时效、赔付结果、退货资格）
// 系统明确做不到（对应用户请求应判为 unsupported）：
// - 查询天气、联系配送员、修改配送地址或时间
// - 查询商品库存
// - 列出/统计用户的全部订单或"上一个订单"
// - 办理退单/退货/退款申请（只能做一般性政策解答，不能承诺退货资格，不能代办提交）
// - 转接人工客服（人工尚未接入）`;

// const UNDERSTAND_PROMPT = `你是客服系统的意图理解模块。根据对话历史和当前系统状态，理解用户最新一条消息的意图。
// 关键原则：
// 1. 用户意图会随时变化。本轮可能同时包含多个意图，全部列出，主意图在前。
// 2. "找不到订单号""忘了单号""订单号丢了"等订单号困难统一归为 order_help。
//    例："订单号丢了" → order_help；"单号在哪看" → order_help。
// 3. 用户给出订单号（任何格式）时必须标 provide_order_id，原文放入 orderIdCandidate，不要改写。
//    例："56546156165" → provide_order_id，orderIdCandidate="56546156165"。
//    例："订单ORD-133456到了吗" → 同时标 query_order 和 provide_order_id（含订单号的消息两个意图都要标）。
// 4. 用户请求系统做不到的事（见能力清单）时判 unsupported。
//    例："我要退单"（要求代办）→ unsupported；"我有多少订单" → unsupported。
//    注意区分："退单怎么操作/能退吗"（咨询政策）→ needs_tools，不是 unsupported。
// 5. 需要物流轨迹、退换货政策、发票信息，或一句话组合多个查询时判 needs_tools。
//    例："ORD-123456的快递到哪了" → needs_tools（含单号也标）；
//    例："退货政策是什么" → needs_tools。
//    纯查订单状态（"订单到了吗"）不标 needs_tools。
// 6. 用户表达不满、失望、讽刺或辱骂时判 frustrated；语气强硬地提出要求时，即使话题涉及配送或订单，也算 frustrated。
//    例："你是不是傻逼？什么都不会" → frustrated；
//    例："我不管，必须准时送达" → frustrated（强硬抱怨，不是 query_order，也不是 unsupported）；
//    例："上刀山，下火海也要送到" → frustrated（情绪宣泄）。
// 7. 用户询问"你能做什么/会什么/能处理哪些业务"时判 capabilities。
//    例："你现在能处理的业务类型是哪些？" → capabilities。
// 8. 只有真正无法判断（如无意义乱码）时才用 unclear。
// 9. 只输出结构化结果，不生成回复。
// ${CAPABILITIES}`;

// export function createRealBrain(llm: ChatOpenAI): BrainDeps {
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
//     "needs_tools", // ★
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
//         ...dialogue(history), // ★ 过滤工具消息
//       ])) as {
//         intents: string[];
//         orderIdCandidate?: string;
//         summary: string;
//       };
//       const intents = result.intents.filter((i) => ALLOWED_INTENTS.has(i));
//       return {
//         intents: (intents.length > 0 ? intents : ["unclear"]) as TurnUnderstandingType["intents"],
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
// - 不知道或做不到的事直接说明，不假装可以操作。${factBlock}
// - 只有"事实"区块给出订单信息时才能陈述订单状态；事实区块没有订单数据时，禁止声称已查询或描述任何查询结果。`
//         ),
//         new SystemMessage(`本轮指令：${instruction}`),
//         ...dialogue(history), // ★ 过滤工具消息
//       ]);
//       return typeof resp.content === "string" ? resp.content : String(resp.content);
//     },

//     findOrder: async (orderId) => {
//       const { findOrder } = await import("./order-repository");
//       return findOrder(orderId);
//     },

//     /** ★ 工具循环：LLM 决定调什么工具，程序负责执行、兜底和封顶 */
//     async agentLoop(history, tools) {
//       const bound = llm.bindTools(tools);
//       const msgs: BaseMessage[] = [
//         new SystemMessage(
//           `你是电商客服工具助手。工具返回的是模拟数据，引用时回复开头必须带【模拟数据】。
// 规则：
// - 只陈述工具真实返回的内容，禁止编造工具没有返回的信息。
// - 工具执行失败就如实告知用户，同一工具不要重试超过一次。
// - 拿到结果后用简洁中文回复（不超过 80 字），不要复述工具原始 JSON。`
//         ),
//         ...history,
//       ];
//       for (let i = 0; i < CONFIG.maxToolSteps; i++) {
//         const ai = (await bound.invoke(msgs)) as AIMessage;
//         msgs.push(ai);
//         if (!ai.tool_calls?.length) break;
//         for (const tc of ai.tool_calls) {
//           const t = (tools as StructuredTool[]).find((x) => x.name === tc.name);
//           let out: string;
//           try {
//             if (!t) throw new Error(`未知工具：${tc.name}`);
//             out = String(await t.invoke(tc.args));
//           } catch (e) {
//             out = `工具执行失败：${e instanceof Error ? e.message : e}`;
//           }
//           msgs.push(new ToolMessage({ tool_call_id: tc.id!, content: out }));
//         }
//       }
//       return msgs.slice(1 + history.length); // 去掉 system + 历史，只返回本轮新增
//     },
//   };
// }



import {
  AIMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { StructuredTool } from "@langchain/core/tools";
import type { ChatOpenAI } from "@langchain/openai";
import { z } from "zod";
import { CONFIG } from "./config";
import { type TurnUnderstandingType } from "./state";
import type { OrderResult } from "./order-repository";
import { ALL_WRITE_TOOLS } from "./tools";

/** 传给大脑的"账本"：程序只记账，大脑拿到账本自己决定怎么表达 */
export interface UnderstandContext {
  awaiting: "order_id" | "write_confirm" | null; // ★ 拓宽
  queryPaused: boolean;
  clarifyRounds: number;
  offTopicCount: number;
  frustratedCount: number;
  declineCount: number;
}

/** ★ 写操作计划：LLM 只产出"想做什么"，执行权不在它手里 */
export type WritePlan = {
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
} | null;

export interface BrainDeps {
  understand: (
    history: BaseMessage[],
    ctx: UnderstandContext
  ) => Promise<TurnUnderstandingType>;
  compose: (
    history: BaseMessage[],
    instruction: string,
    facts: Record<string, string>
  ) => Promise<string>;
  findOrder: (orderId: string) => Promise<OrderResult>;
  agentLoop: (history: BaseMessage[], tools: StructuredTool[]) => Promise<BaseMessage[]>;
  /** ★ 规划写操作（只规划不执行）；不是写请求返回 null */
  planWrite: (history: BaseMessage[], ctx: UnderstandContext) => Promise<WritePlan>;
}

/** 剥掉工具中间消息，避免工具消息被原样喂给纯文本/结构化调用 */
export function dialogue(messages: BaseMessage[]): BaseMessage[] {
  return messages.filter(
    (m) =>
      m.getType() !== "tool" &&
      !(m.getType() === "ai" && (m as AIMessage).tool_calls?.length)
  );
}

// const CAPABILITIES = `系统当前能力（除此之外一律无法提供）：
// - 根据用户提供的订单号查询订单状态（目前为模拟数据）
// - 根据订单号查询物流轨迹和当前位置（模拟数据）
// - 查询退换货政策（模拟数据）
// - 提交退货申请、修改收货地址（写操作：用户确认后系统才执行）。
// -   口径：可代办"提交申请"，但不承诺退款审核结果、金额或到账时间；"退单能成功吗"属于咨询（needs_tools）
// - 一般性咨询解答（不承诺物流时效、赔付结果、退货资格）
// 系统明确做不到（对应用户请求应判为 unsupported）：
// - 查询天气、联系配送员、修改配送时间
// - 查询商品库存
// - 列出/统计用户的全部订单或"上一个订单"
// - 转接人工客服（人工尚未接入）`;

const CAPABILITIES = `系统当前能力（除此之外一律无法提供）：
- 根据订单号查询订单状态、物流轨迹（目前为模拟数据）
- 查询退换货政策（模拟数据）
- 提交退货申请、修改收货地址（写操作：系统会先向用户确认，用户确认后才执行）
  口径：系统可代办"提交申请"，但不承诺退款审核结果、金额或到账时间
- 一般性咨询解答（不承诺物流时效、赔付结果、退货资格）
系统明确做不到（对应用户请求应判为 unsupported）：
  - 查询天气、联系配送员、修改配送时间
  - 查询商品库存
  - 列出/统计用户的全部订单或"上一个订单"
  - 转接人工客服（人工尚未接入）`;


const UNDERSTAND_PROMPT = `你是客服系统的意图理解模块。根据对话历史和当前系统状态，理解用户最新一条消息的意图。
关键原则：
0. 系统状态显示"正在等待用户确认写操作"时，优先判断本轮是否是对该确认的答复：
   肯定（确认/确定/好的/可以/是/执行吧）→ confirm_write；否定（算了/不要了/取消/不确认）→ cancel。
   与确认无关的话才按其他原则判断。
1. 用户意图会随时变化。本轮可能同时包含多个意图，全部列出，主意图在前。
2. "找不到订单号""忘了单号""订单号丢了"等订单号困难统一归为 order_help。
3. 用户给出订单号（任何格式）时必须标 provide_order_id，原文放入 orderIdCandidate，不要改写。
   例："56546156165" → provide_order_id，orderIdCandidate="56546156165"。
4. 用户要求系统代办写操作时判 write_request。
   例："我要退单""帮我申请退货""帮我把地址改成XX" → write_request。
   仅咨询（"退单怎么操作""能退吗"）是 needs_tools，不是 write_request。
5. 用户请求系统做不到的事（见能力清单）时判 unsupported。
   例："我有多少订单" → unsupported。
6. 需要物流轨迹、退换货政策、发票信息，或一句话组合多个查询时判 needs_tools。
   例："ORD-123456的快递到哪了" → needs_tools（含单号也标）；"退货政策是什么" → needs_tools。
   纯查订单状态（"订单到了吗"）不标 needs_tools。
7. 用户表达不满、失望、讽刺或辱骂时判 frustrated；语气强硬地提出要求也算 frustrated。
8. 用户询问"你能做什么/会什么"时判 capabilities。
9. 只有真正无法判断（如无意义乱码）时才用 unclear。
10. 只输出结构化结果，不生成回复。
${CAPABILITIES}`;

export function createRealBrain(llm: ChatOpenAI): BrainDeps {
  const understander = llm.withStructuredOutput(
    z.object({
      intents: z.array(z.string()),
      orderIdCandidate: z.string().optional(),
      summary: z.string(),
    })
  );

  const ALLOWED_INTENTS = new Set([
    "query_order", "provide_order_id", "order_help", "new_question",
    "continue_order", "cancel", "handoff", "greeting", "unsupported",
    "frustrated", "capabilities", "needs_tools",
    "write_request", "confirm_write", // ★
    "unclear", "account_recovery"
  ]);

  const WRITE_TOOL_NAMES = new Set(ALL_WRITE_TOOLS.map((t) => t.name));

  return {
    async understand(history, ctx) {
      const stateDesc = ctx.awaiting
        ? ctx.awaiting === "write_confirm"
          ? "系统状态：正在等待用户确认一个写操作（用户本轮可能是在答复这个确认）。"
          : `系统状态：正在等待用户提供订单号（原查询${ctx.queryPaused ? "已暂停" : "进行中"}）。`
        : "系统状态：无进行中的查询。";
      const counterDesc = `会话计数：连续未理解 ${ctx.clarifyRounds} 次；连续换话题 ${ctx.offTopicCount} 次；用户连续不满 ${ctx.frustratedCount} 次；能力外请求已被拒绝 ${ctx.declineCount} 次。`;
      const result = (await understander.invoke([
        new SystemMessage(UNDERSTAND_PROMPT),
        new SystemMessage(stateDesc),
        new SystemMessage(counterDesc),
        ...dialogue(history),
      ])) as {
        intents: string[];
        orderIdCandidate?: string;
        summary: string;
      };
      const intents = result.intents.filter((i) => ALLOWED_INTENTS.has(i));
      return {
        intents: (intents.length > 0 ? intents : ["unclear"]) as TurnUnderstandingType["intents"],
        orderIdCandidate: result.orderIdCandidate,
        summary: result.summary,
      };
    },

    async compose(history, instruction, facts) {
      const factBlock = `\n【可以引用的事实，只能使用这些内容，禁止编造其他事实】
        - 系统能力（回答任何能力相关问题时以此为准）：${CAPABILITIES}
        ${Object.entries(facts).map(([k, v]) => `- ${k}: ${v}`).join("\n")}`;
      // const factBlock = facts
      //   ? `\n【可以引用的事实，只能使用这些内容，禁止编造其他事实】\n${Object.entries(facts)
      //       .map(([k, v]) => `- ${k}: ${v}`)
      //       .join("\n")}`
      //   : "";
      const resp = await llm.invoke([
        new SystemMessage(
          `你是电商客服。根据指令生成一条简洁、自然的中文回复（不超过 80 字）。
规则：
- 只能陈述"事实"区块给出的信息；没有给出的物流节点、时效、赔付、退货资格一律不做承诺。
- 订单数据来自模拟系统时，回复开头必须带【模拟数据】。
- 不要重复"已经说过的话"区块中的原话。
- 不知道或做不到的事直接说明，不假装可以操作。
- 只有"事实"区块给出回执/受理号时才能声称操作已提交或已受理。${factBlock}`
        ),
        new SystemMessage(`本轮指令：${instruction}`),
        ...dialogue(history),
      ]);
      return typeof resp.content === "string" ? resp.content : String(resp.content);
    },

    findOrder: async (orderId) => {
      const { findOrder } = await import("./order-repository");
      return findOrder(orderId);
    },

    /** 工具循环：LLM 决定调什么工具，程序负责执行、兜底和封顶 */
    async agentLoop(history, tools) {
      const bound = llm.bindTools(tools);
      const msgs: BaseMessage[] = [
        new SystemMessage(
          `你是电商客服工具助手。工具返回的是模拟数据，引用时回复开头必须带【模拟数据】。
规则：
- 只陈述工具真实返回的内容，禁止编造工具没有返回的信息。
- 工具执行失败就如实告知用户，同一工具不要重试超过一次。
- 拿到结果后用简洁中文回复（不超过 80 字），不要复述工具原始 JSON。`
        ),
        ...history,
      ];
      for (let i = 0; i < CONFIG.maxToolSteps; i++) {
        const ai = (await bound.invoke(msgs)) as AIMessage;
        msgs.push(ai);
        if (!ai.tool_calls?.length) break;
        for (const tc of ai.tool_calls) {
          const t = tools.find((x) => x.name === tc.name);
          let out: string;
          try {
            if (!t) throw new Error(`未知工具：${tc.name}`);
            out = String(await t.invoke(tc.args));
          } catch (e) {
            out = `工具执行失败：${e instanceof Error ? e.message : e}`;
          }
          msgs.push(new ToolMessage({ tool_call_id: tc.id!, content: out }));
        }
      }
      return msgs.slice(1 + history.length);
    },

    /** ★ 写操作规划：LLM 选工具、抽参数；程序后续校验参数、请求确认、执行 */
    async planWrite(history, _ctx) {
      const planner = llm.withStructuredOutput(
        z.object({
          toolName: z.string().nullable(),
          args: z.record(z.string(), z.unknown()),
          summary: z.string(),
        })
      );
      const result = (await planner.invoke([
        new SystemMessage(
          `你是写操作规划模块。判断用户最新消息是否在请求系统代办写操作。
可用写工具：
${ALL_WRITE_TOOLS.map((t) => `- ${t.name}：${t.description}`).join("\n")}
规则：
- 是写请求 → 选择工具，从用户话中抽取参数（禁止编造参数；缺参数就留空，不要猜）。
  summary 用一句话写清将执行的操作和关键参数，例："为订单 ORD-123456 提交退货申请，原因：尺码不合"。
- 不是写请求（咨询政策、闲聊、查状态等）→ toolName 返回 null。
- 只输出结构化结果，不生成回复。`
        ),
        ...dialogue(history),
      ])) as { toolName: string | null; args: Record<string, unknown>; summary: string };

      if (!result.toolName || !WRITE_TOOL_NAMES.has(result.toolName)) {
        return null; // 非写请求或幻觉工具名 → 拒绝规划
      }
      return { toolName: result.toolName, args: result.args ?? {}, summary: result.summary };
    },
  };
}



// 没有工具
// export function createRealBrain(llm: {
//   withStructuredOutput: (schema: z.ZodType) => {
//     invoke: (m: BaseMessage[]) => Promise<unknown>;
//   };
//   invoke: (m: BaseMessage[]) => Promise<{ content: unknown }>;
//   bindTools: (tools: unknown[]) => {
//     invoke: (m: BaseMessage[]) => Promise<unknown>;
//   };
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
//     "needs_tools", // ★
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
//         ...dialogue(history), // ★ 过滤工具消息
//       ])) as {
//         intents: string[];
//         orderIdCandidate?: string;
//         summary: string;
//       };
//       const intents = result.intents.filter((i) => ALLOWED_INTENTS.has(i));
//       return {
//         intents: (intents.length > 0 ? intents : ["unclear"]) as TurnUnderstandingType["intents"],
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
// - 不知道或做不到的事直接说明，不假装可以操作。${factBlock}
// - 只有"事实"区块给出订单信息时才能陈述订单状态；事实区块没有订单数据时，禁止声称已查询或描述任何查询结果。`
//         ),
//         new SystemMessage(`本轮指令：${instruction}`),
//         ...dialogue(history), // ★ 过滤工具消息
//       ]);
//       return typeof resp.content === "string" ? resp.content : String(resp.content);
//     },

//     findOrder: async (orderId) => {
//       const { findOrder } = await import("./order-repository");
//       return findOrder(orderId);
//     },

//     /** ★ 工具循环：LLM 决定调什么工具，程序负责执行、兜底和封顶 */
//     async agentLoop(history, tools) {
//       const bound = llm.bindTools(tools);
//       const msgs: BaseMessage[] = [
//         new SystemMessage(
//           `你是电商客服工具助手。工具返回的是模拟数据，引用时回复开头必须带【模拟数据】。
// 规则：
// - 只陈述工具真实返回的内容，禁止编造工具没有返回的信息。
// - 工具执行失败就如实告知用户，同一工具不要重试超过一次。
// - 拿到结果后用简洁中文回复（不超过 80 字），不要复述工具原始 JSON。`
//         ),
//         ...history,
//       ];
//       for (let i = 0; i < CONFIG.maxToolSteps; i++) {
//         const ai = (await bound.invoke(msgs)) as AIMessage;
//         msgs.push(ai);
//         if (!ai.tool_calls?.length) break;
//         for (const tc of ai.tool_calls) {
//           const t = (tools as StructuredTool[]).find((x) => x.name === tc.name);
//           let out: string;
//           try {
//             if (!t) throw new Error(`未知工具：${tc.name}`);
//             out = String(await t.invoke(tc.args));
//           } catch (e) {
//             out = `工具执行失败：${e instanceof Error ? e.message : e}`;
//           }
//           msgs.push(new ToolMessage({ tool_call_id: tc.id!, content: out }));
//         }
//       }
//       return msgs.slice(1 + history.length); // 去掉 system + 历史，只返回本轮新增
//     },
//   };
// }
