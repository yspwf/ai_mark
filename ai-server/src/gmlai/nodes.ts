// import { interrupt } from "@langchain/langgraph";
// import {
//   HumanMessage,
//   SystemMessage,
//   AIMessage,
//   type BaseMessage,
// } from "@langchain/core/messages";
// import { llm } from "./llm";
// import {
//   CONFIG,
//   HANDOFF_KEYWORDS,
//   ORDER_EXTRACT_REGEX,
//   ORDER_EXTRACT_REGEX_GLOBAL,
//   ORDER_FORMAT_REGEX,
// } from "./config";
// import { getTrimmedHistory } from "./context";
// import { findOrder } from "./order-repository";
// import {
//   classifyTool,
//   queryOrderTool,
//   askClarificationTool,
//   generalAnswerTool,
// } from "./tools";
// import {
//   INTENT_PROMPT,
//   ORDER_AGENT_PROMPT,
//   GENERAL_PROMPT,
//   GREETING_PROMPT,
//   NON_BUSINESS_PROMPT,
// } from "./prompts";
// import type { CSStateType, Intent } from "./state";
// import { MSG_NAME, getTurnReplies, reviewTurnReplies } from "./review";
// // ── 合并新增：混合分类的规则层与 LLM 层 ──
// import { matchHandoffKeyword, matchCancelKeyword } from "./rules";
// import { classifyResume } from "./resume-classifier";

// // ─────────────────────────────────────────────
// // 节点 0：前置规则（最高优先级，不进 LLM）
// // ─────────────────────────────────────────────
// export function preRoute(state: CSStateType): Partial<CSStateType> {
//   const last = state.messages.at(-1);
//   const text = typeof last?.content === "string" ? last.content : "";

//   if (HANDOFF_KEYWORDS.some((k) => text.includes(k))) {
//     return { activeIntent: "system_control", handoffReason: "system_control_keyword" };
//   }

//   // 新的一轮用户输入：清理上一轮的路由/缓存字段
//   return {
//     activeIntent: undefined,
//     generalAnswer: undefined,
//     clarificationQuestion: undefined,
//     nextStep: undefined,
//     clarifyRounds: 0,
//   };
// }

// // ─────────────────────────────────────────────
// // 节点 1：多标签分类（strict: true + 代码重排）
// // ─────────────────────────────────────────────
// export async function classify(state: CSStateType): Promise<Partial<CSStateType>> {
//   const history = await getTrimmedHistory(state.messages, 1024);

//   const bound = llm.bindTools([classifyTool], {
//     tool_choice: { type: "function", function: { name: "classify_intent" } },
//     strict: true,
//   });

//   const resp = await bound.invoke([new SystemMessage(INTENT_PROMPT), ...history]);

//   const call = resp.tool_calls?.[0];
//   if (!call) {
//     console.error("[classify] 缺少 tool_call, raw:", resp.content);
//     return {
//       activeIntent: "ambiguous",
//       activeConfidence: 0.3,
//       deferredIntents: [],
//       intentCursor: 0,
//       isDeferred: false,
//       nextStep: undefined,
//     };
//   }

//   const parsed = classifyTool.schema.safeParse(call.args);
//   if (!parsed.success) {
//     console.error("[classify] schema 校验失败:", parsed.error.issues, call.args);
//     return {
//       activeIntent: "ambiguous",
//       activeConfidence: 0.3,
//       deferredIntents: [],
//       intentCursor: 0,
//       isDeferred: false,
//       nextStep: undefined,
//     };
//   }

//   // 固定优先级重排，保证确定性（不依赖模型排列顺序）
//   const PRIORITY: Intent[] = [
//     "business_specific",
//     "business_general",
//     "greeting",
//     "non_business",
//     "ambiguous",
//   ];
//   const sorted = [...parsed.data.intents].sort(
//     (a, b) => PRIORITY.indexOf(a.intent) - PRIORITY.indexOf(b.intent)
//   );

//   const primary = sorted[0]!;
//   // 过滤掉次要意图中的 ambiguous，避免续跑时重复追问
//   const deferred = sorted
//     .slice(1)
//     .map((i) => i.intent)
//     .filter((i) => i !== "ambiguous");

//   return {
//     intents: parsed.data.intents,
//     activeIntent: primary.intent,
//     activeConfidence: primary.confidence,
//     deferredIntents: deferred,
//     intentCursor: 0,
//     isDeferred: false,
//     nextStep: undefined,
//   };
// }

// // ─────────────────────────────────────────────
// // 共享：订单查询 + 回复（orderAgent 与 awaitClarification 复用）
// // ─────────────────────────────────────────────
// async function queryOrderAndReply(orderId: string): Promise<Partial<CSStateType>> {
//   let orderData;
//   try {
//     orderData = await findOrder(orderId);
//   } catch {
//     return {
//       orderId: undefined,
//       orderData: undefined,
//       clarifyRounds: 0,
//       ambiguousRounds: 0,
//       nextStep: undefined,
//       messages: [new AIMessage("【模拟查询】订单查询暂时不可用，请稍后重试。")],
//     };
//   }
//   if (!orderData) {
//     return {
//       orderId: undefined,
//       orderData: undefined,
//       clarifyRounds: 0,
//       ambiguousRounds: 0,
//       nextStep: undefined,
//       messages: [new AIMessage(`【模拟查询】未找到订单 ${orderId}，请核对订单号。`)],
//     };
//   }
//   const reply =
//     `【模拟查询】订单 ${orderData.orderId} 当前状态：${orderData.status}，` +
//     `物流信息：${orderData.logistics}，${orderData.eta}。`;
//   return {
//     orderId,
//     orderData,
//     clarifyRounds: 0,
//     ambiguousRounds: 0,
//     nextStep: undefined,
//     messages: [new AIMessage(reply)],
//   };
// }

// // ─────────────────────────────────────────────
// // 节点 2a：具体订单 Agent（兜底 + 强制澄清）
// // ─────────────────────────────────────────────
// export async function orderAgent(state: CSStateType): Promise<Partial<CSStateType>> {
//   const history = await getTrimmedHistory(state.messages);
//   const bound = llm.bindTools([queryOrderTool, askClarificationTool], {
//     tool_choice: "required",
//     strict: true,
//   });

//   const resp = await bound.invoke([new SystemMessage(ORDER_AGENT_PROMPT), ...history]);

//   const call = resp.tool_calls?.[0];
//   if (!call) {
//     console.error("[orderAgent] 缺少 tool_call, raw:", resp.content);
//     return enterClarify(state, "我需要再确认一下，请问能提供订单号吗？", ["orderId"]);
//   }

//   if (call.name === "ask_clarification") {
//     const args = askClarificationTool.schema.parse(call.args);
//     return enterClarify(state, args.question, args.missingFields);
//   }

//   if (call.name === "query_order") {
//     const parsed = queryOrderTool.schema.safeParse(call.args);
//     if (!parsed.success) {
//       return forceClarify(state, parsed.error.issues.map((i) => i.message).join("；"));
//     }
//     if (parsed.data.ambiguity.trim()) {
//       return forceClarify(state, parsed.data.ambiguity);
//     }
//     if (parsed.data.confidence < CONFIG.thresholds.orderConfidence) {
//       return forceClarify(state, "订单号置信度不足");
//     }

//     const orderId = parsed.data.orderId;
//     // 只检查最近 2 条用户消息，避免几十轮前的无关订单号被当作"本轮明确提供"
//     const recentHumanMessages = state.messages
//       .filter((m) => m.getType() === "human")
//       .slice(-2);
//     const providedByUser = recentHumanMessages.some(
//       (message) =>
//         typeof message.content === "string" &&
//         (message.content.match(ORDER_EXTRACT_REGEX_GLOBAL) ?? []).some((id) => id === orderId)
//     );

//     if (!ORDER_FORMAT_REGEX.test(orderId) || !providedByUser) {
//       return forceClarify(state, "请提供完整、明确的订单号");
//     }

//     // 合并改动：查询+回复逻辑抽为共享函数
//     return queryOrderAndReply(orderId);
//   }

//   throw new Error(`未预期的工具: ${call.name}`);
// }

// async function forceClarify(state: CSStateType, reason: string): Promise<Partial<CSStateType>> {
//   const history = await getTrimmedHistory(state.messages);
//   const bound = llm.bindTools([askClarificationTool], {
//     tool_choice: { type: "function", function: { name: "ask_clarification" } },
//     strict: true,
//   });

//   const resp = await bound.invoke([
//     new SystemMessage(ORDER_AGENT_PROMPT),
//     ...history,
//     new SystemMessage(
//       `上一次调用 query_order 未通过检查：${reason}。请调用 ask_clarification，并把 orderId 放进 missingFields。`
//     ),
//   ]);

//   const call = resp.tool_calls?.[0];
//   if (!call) {
//     return enterClarify(state, "请问您要查询的订单号是多少？", ["orderId"]);
//   }
//   const args = askClarificationTool.schema.parse(call.args);
//   return enterClarify(state, args.question, args.missingFields);
// }

// /**
//  * 记录澄清问题，由 awaitClarification 节点执行 interrupt。
//  * 澄清轮次只在这里 +1（每次"发起提问"算一轮）；
//  * awaitClarification 内部的无效回复按轮次消耗额度，两处不重复累加。
//  */
// function enterClarify(
//   state: CSStateType,
//   question: string,
//   missingFields: string[]
// ): Partial<CSStateType> {
//   const rounds = state.clarifyRounds + 1;
//   if (rounds > CONFIG.maxClarifyRounds) {
//     return {
//       activeIntent: "system_control",
//       handoffReason: "clarify_loop_exceeded",
//       clarifyRounds: 0,
//       nextStep: undefined,
//     };
//   }
//   return {
//     clarifyRounds: rounds,
//     clarificationQuestion: question,
//     clarificationFields: missingFields,
//     nextStep: undefined,
//   };
// }

// // ─────────────────────────────────────────────
// // 澄清话术（合并自文件二）
// // ─────────────────────────────────────────────

// /** 首轮兜底话术：正常情况下由 enterClarify 写入的 LLM 话术优先 */
// const DEFAULT_CLARIFY_QUESTION = "请提供订单号，我帮您查询（格式如 ORD-123456）。";

// /**
//  * off_topic 追问模板：LLM 的 ack + 统一的后续引导。
//  * 第 1 次 off_topic 问"是否继续查询"，第 2 次起主动递 handoff 台阶。
//  */
// function buildOffTopicQuestion(ack: string, offTopicCount: number): string {
//   const tail =
//     offTopicCount >= 2
//       ? "需要联系人工客服吗？您也可以直接把订单号发给我继续查询～"
//       : "还需要我为您继续查询订单吗？直接把订单号发给我就可以～";
//   return `${ack}${tail}`;
// }

// /** 降级追问话术（LLM 失败 / unclear 时按轮次使用） */
// const CLARIFY_REASK = [
//   "抱歉，我还没有识别到有效的订单号。请直接发送订单号，格式如 ORD-123456～",
//   "可能我暂时没理解您的回复😊 请提供订单号（如 ORD-123456）；也可以回复「取消」结束查询。",
// ] as const;

// // ─────────────────────────────────────────────
// // 节点：订单号澄清（合并版：三层混合分类 + while 循环 interrupt）
// // ─────────────────────────────────────────────

// /**
//  * 单节点内 while 循环 interrupt：
//  * - interrupt() 在恢复时按调用顺序依次返回各轮输入，question 随轮次更新 → 不复读话术
//  * - 中间轮次不经过 state，各轮问答累积在 pending 中，终止时一次性写回
//  * - 所有终止分支都清空 clarificationQuestion，避免条件边把流程路由回本节点重复 interrupt
//  *
//  * 三层分类：
//  *   第 1 层 控制流关键词（高精度，命中即执行）
//  *   第 2 层 标准单号正则（命中 → order_agent 复查）
//  *   第 3 层 LLM 语义兜底（非标准单号 / 未命中关键词的转人工、取消 / 插问）
//  *   降级    LLM 失败或 unclear → 按轮次递进追问
//  */
// export async function awaitClarification(state: CSStateType): Promise<Partial<CSStateType>> {
//   const missing = state.clarificationFields;
//   let rounds = state.clarifyRounds; // enterClarify 已把"发起首轮提问"计为第 1 轮
//   let offTopicCount = 0;
//   let question = state.clarificationQuestion ?? DEFAULT_CLARIFY_QUESTION;
//   const pending: BaseMessage[] = []; // 累积各轮问答，终止时写回

//   while (true) {
//     const resumeValue = interrupt({ question, missingFields: missing }) as string;
//     pending.push(new AIMessage(question), new HumanMessage(resumeValue));

//     // ══════ 第 1 层：控制流关键词（高精度快路径）══════
//     if (matchHandoffKeyword(resumeValue)) {
//       return finishHandoff(pending, "system_control_keyword");
//     }
//     if (matchCancelKeyword(resumeValue)) {
//       return finishCancel(pending);
//     }

//     // ══════ 第 2 层：标准格式订单号 → 交 order_agent 复查 ══════
//     const extracted = ORDER_EXTRACT_REGEX.exec(resumeValue);
//     if (extracted) {
//       return {
//         messages: pending,
//         clarificationQuestion: undefined,
//         clarificationFields: [],
//         clarifyRounds: 0,
//         nextStep: "order_agent",
//       };
//     }

//     // ══════ 轮次递增 + 上限检查（off_topic 也消耗轮次额度）══════
//     rounds++;
//     if (rounds > CONFIG.maxClarifyRounds) {
//       return finishHandoff(pending, "clarify_loop_exceeded");
//     }

//     // ══════ 第 3 层：LLM 语义兜底 ══════
//     const llmResult = await classifyResume(resumeValue, question);

//     if (llmResult) {
//       switch (llmResult.intent) {
//         case "order_id": {
//           // 非标准格式但确实是订单号（如"我的单号是123456"）。
//           // 不走 order_agent：其 providedByUser 检查基于标准格式正则，
//           // 非标准单号会被拦截再次澄清，造成死循环 → 这里内联查询。
//           if (llmResult.orderId) {
//             const result = await queryOrderAndReply(llmResult.orderId);
//             return {
//               ...result,
//               messages: [...pending, ...(result.messages ?? [])],
//               clarificationQuestion: undefined,
//               clarificationFields: [],
//               clarifyRounds: 0,
//             };
//           }
//           break;
//         }

//         case "handoff":
//           return finishHandoff(pending, "user_request");

//         case "cancel":
//           return finishCancel(pending);

//         case "off_topic": {
//           // ack 回应用户的问题，尾部由模板统一拼接引导/出口
//           const ack = llmResult.ack ?? "您问的我这边暂时帮不上忙。";
//           offTopicCount++;
//           question = buildOffTopicQuestion(ack, offTopicCount);
//           continue; // 携带新话术进入下一轮 interrupt
//         }

//         case "unclear":
//           break; // 落入下方降级追问
//       }
//     }

//     // ══════ 降级追问：LLM 失败 / unclear → 按轮次递进 ══════
//     question = CLARIFY_REASK[Math.min(rounds - 1, CLARIFY_REASK.length - 1)];
//   }
// }

// /** 终止动作：转人工（沿用文件一的路由约定：activeIntent=system_control） */
// function finishHandoff(pending: BaseMessage[], reason: string): Partial<CSStateType> {
//   return {
//     messages: pending,
//     activeIntent: "system_control",
//     handoffReason: reason,
//     clarificationQuestion: undefined,
//     clarificationFields: [],
//     clarifyRounds: 0,
//     nextStep: undefined,
//   };
// }

// /** 终止动作：用户取消查询（本轮以取消话术收尾） */
// function finishCancel(pending: BaseMessage[]): Partial<CSStateType> {
//   return {
//     messages: [
//       ...pending,
//       new AIMessage("好的，已为您取消本次查询。有其他问题随时找我～"),
//     ],
//     clarificationQuestion: undefined,
//     clarificationFields: [],
//     clarifyRounds: 0,
//     nextStep: undefined,
//   };
// }

// // ─────────────────────────────────────────────
// // 节点 2b-1：通用咨询回答（保持不变）
// // ─────────────────────────────────────────────
// export async function generalAnswer(state: CSStateType): Promise<Partial<CSStateType>> {
//   if (state.generalAnswer) return {};
//   const history = await getTrimmedHistory(state.messages);
//   const bound = llm.bindTools([generalAnswerTool], {
//     tool_choice: "required",
//     strict: true,
//   });

//   const resp = await bound.invoke([new SystemMessage(GENERAL_PROMPT), ...history]);

//   const call = resp.tool_calls?.[0];
//   let answer = "";
//   let needsOrder = true;

//   if (call) {
//     const parsed = generalAnswerTool.schema.safeParse(call.args);
//     if (parsed.success) {
//       answer = parsed.data.answer;
//       needsOrder = parsed.data.needsOrder;
//     } else {
//       console.error("[generalAnswer] schema 校验失败:", parsed.error.issues, call.args);
//       answer = typeof resp.content === "string" ? resp.content : String(resp.content);
//     }
//   } else {
//     console.error("[generalAnswer] 缺少 tool_call, raw:", resp.content);
//     answer = typeof resp.content === "string" ? resp.content : String(resp.content);
//   }

//   if (!answer.trim()) {
//     answer = "这类问题需要结合您的具体订单判断。";
//   }

//   if (!needsOrder || state.orderId) {
//     return {
//       generalAnswer: undefined,
//       ambiguousRounds: 0,
//       messages: [new AIMessage(answer)],
//     };
//   }
//   return { generalAnswer: answer };
// }

// // ─────────────────────────────────────────────
// // 节点 2b-2：通用咨询等待单号（保持不变）
// // ─────────────────────────────────────────────
// export function generalAwaitOrder(state: CSStateType): Partial<CSStateType> {
//   if (state.orderId) return {};

//   const answer = state.generalAnswer ?? "这类问题需要结合您的具体订单判断。";
//   const userReply = interrupt({ question: answer, missingFields: ["orderId"] }) as string;

//   if (HANDOFF_KEYWORDS.some((keyword) => userReply.includes(keyword))) {
//     return {
//       messages: [new AIMessage(answer), new HumanMessage(userReply)],
//       generalAnswer: undefined,
//       activeIntent: "system_control",
//       handoffReason: "system_control_keyword",
//       nextStep: undefined,
//     };
//   }

//   const base = {
//     messages: [new AIMessage(answer), new HumanMessage(userReply)],
//     generalAnswer: undefined,
//   };
//   if (ORDER_EXTRACT_REGEX.test(userReply)) {
//     return { ...base, nextStep: "order_agent" as const };
//   }
//   return { ...base, nextStep: "classify" as const };
// }

// // ─────────────────────────────────────────────
// // 节点 2c：寒暄（保持不变）
// // ─────────────────────────────────────────────
// export async function greeting(state: CSStateType): Promise<Partial<CSStateType>> {
//   const history = await getTrimmedHistory(state.messages, 1024);
//   const resp = await llm.invoke([new SystemMessage(GREETING_PROMPT), ...history]);
//   return {
//     messages: [new AIMessage(String(resp.content))],
//     ambiguousRounds: 0,
//   };
// }

// // ─────────────────────────────────────────────
// // 节点 2d：非业务（保持不变）
// // ─────────────────────────────────────────────
// export async function nonBusiness(state: CSStateType): Promise<Partial<CSStateType>> {
//   const history = await getTrimmedHistory(state.messages, 1024);
//   const resp = await llm.invoke([new SystemMessage(NON_BUSINESS_PROMPT), ...history]);
//   return {
//     messages: [new AIMessage(String(resp.content))],
//     ambiguousRounds: 0,
//   };
// }

// // ─────────────────────────────────────────────
// // 节点 2e：模糊澄清（保持不变）
// // ─────────────────────────────────────────────
// export function ambiguous(state: CSStateType): Partial<CSStateType> {
//   const rounds = state.ambiguousRounds + 1;
//   if (rounds > CONFIG.maxClarifyRounds) {
//     return {
//       activeIntent: "system_control",
//       handoffReason: "ambiguous_loop_exceeded",
//       ambiguousRounds: 0,
//     };
//   }
//   return {
//     ambiguousRounds: rounds,
//     deferredIntents: [],
//     intentCursor: 0,
//     isDeferred: false,
//     messages: [
//       new AIMessage({
//         content:
//           "抱歉，我还不太确定您的意思。您是想查询订单、处理物流或售后问题吗？可以具体说一下～",
//         name: MSG_NAME.ambiguous,
//       }),
//     ],
//   };
// }

// // ─────────────────────────────────────────────
// // 节点 2f：转人工（保持不变）
// // ─────────────────────────────────────────────
// export function handoff(state: CSStateType): Partial<CSStateType> {
//   console.warn(`[handoff] 转人工，原因: ${state.handoffReason ?? "unknown"}`);
//   return {
//     messages: [
//       new AIMessage({
//         content: "好的，正在为您转接人工客服，请稍候～",
//         name: MSG_NAME.handoff,
//       }),
//     ],
//     clarifyRounds: 0,
//     ambiguousRounds: 0,
//   };
// }

// // ─────────────────────────────────────────────
// // 回复审查节点（保持不变）
// // ─────────────────────────────────────────────
// export function reviewReply(state: CSStateType): Partial<CSStateType> {
//   const violations = reviewTurnReplies(getTurnReplies(state.messages));
//   if (violations.length > 0) {
//     console.error("[reviewReply] 本轮回复不一致:", violations);
//   }
//   return {};
// }

// // ─────────────────────────────────────────────
// // 节点 3：多标签兜底——串行续跑 deferred 意图（保持不变）
// // ─────────────────────────────────────────────
// export function resumeDeferred(state: CSStateType): Partial<CSStateType> {
//   const nextCursor = state.intentCursor;
//   if (nextCursor >= state.deferredIntents.length) {
//     return { deferredIntents: [], intentCursor: 0, isDeferred: false };
//   }
//   const nextIntent = state.deferredIntents[nextCursor]!;
//   return {
//     activeIntent: nextIntent,
//     activeConfidence: 1,
//     isDeferred: true,
//     intentCursor: nextCursor + 1,
//   };
// }


import { interrupt } from "@langchain/langgraph";
import {
  HumanMessage,
  SystemMessage,
  AIMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import { llm } from "./llm";
import {
  CONFIG,
  HANDOFF_KEYWORDS,
  ORDER_EXTRACT_REGEX,
  ORDER_EXTRACT_REGEX_GLOBAL,
  ORDER_FORMAT_REGEX,
} from "./config";
import { getTrimmedHistory } from "./context";
import { findOrder } from "./order-repository";
import {
  classifyTool,
  queryOrderTool,
  askClarificationTool,
  generalAnswerTool,
} from "./tools";
import {
  INTENT_PROMPT,
  ORDER_AGENT_PROMPT,
  GENERAL_PROMPT,
  GREETING_PROMPT,
  NON_BUSINESS_PROMPT,
} from "./prompts";
import type { CSStateType, Intent } from "./state";
import { MSG_NAME, getTurnReplies, reviewTurnReplies } from "./review";
import { matchHandoffKeyword, matchCancelKeyword } from "./rules";
import { classifyResume, type ResumeIntent } from "./resume-classifier";

// ─────────────────────────────────────────────
// 节点 0：前置规则（最高优先级，不进 LLM）
// ─────────────────────────────────────────────
export function preRoute(state: CSStateType): Partial<CSStateType> {
  const last = state.messages.at(-1);
  const text = typeof last?.content === "string" ? last.content : "";

  if (HANDOFF_KEYWORDS.some((k) => text.includes(k))) {
    return { activeIntent: "system_control", handoffReason: "system_control_keyword" };
  }

  // 新的一轮用户输入：清理上一轮的路由/缓存字段
  // ★ P0-3：generalAnswer 用 null 显式清空（undefined 可能被当作"无更新"跳过）
  return {
    activeIntent: undefined,
    generalAnswer: null,
    clarificationQuestion: undefined,
    nextStep: undefined,
    clarifyRounds: 0,
  };
}

// ─────────────────────────────────────────────
// 节点 1：多标签分类（strict: true + 代码重排）
// ─────────────────────────────────────────────
export async function classify(state: CSStateType): Promise<Partial<CSStateType>> {
  const history = await getTrimmedHistory(state.messages, 1024);

  const bound = llm.bindTools([classifyTool], {
    tool_choice: { type: "function", function: { name: "classify_intent" } },
    strict: true,
  });

  const resp = await bound.invoke([new SystemMessage(INTENT_PROMPT), ...history]);

  const call = resp.tool_calls?.[0];
  if (!call) {
    console.error("[classify] 缺少 tool_call, raw:", resp.content);
    return {
      activeIntent: "ambiguous",
      activeConfidence: 0.3,
      deferredIntents: [],
      intentCursor: 0,
      isDeferred: false,
      nextStep: undefined,
    };
  }

  const parsed = classifyTool.schema.safeParse(call.args);
  if (!parsed.success) {
    console.error("[classify] schema 校验失败:", parsed.error.issues, call.args);
    return {
      activeIntent: "ambiguous",
      activeConfidence: 0.3,
      deferredIntents: [],
      intentCursor: 0,
      isDeferred: false,
      nextStep: undefined,
    };
  }

  // 固定优先级重排，保证确定性（不依赖模型排列顺序）
  const PRIORITY: Intent[] = [
    "business_specific",
    "business_general",
    "greeting",
    "non_business",
    "ambiguous",
  ];
  const sorted = [...parsed.data.intents].sort(
    (a, b) => PRIORITY.indexOf(a.intent) - PRIORITY.indexOf(b.intent)
  );

  const primary = sorted[0]!;
  const deferred = sorted
    .slice(1)
    .map((i) => i.intent)
    .filter((i) => i !== "ambiguous");

  return {
    intents: parsed.data.intents,
    activeIntent: primary.intent,
    activeConfidence: primary.confidence,
    deferredIntents: deferred,
    intentCursor: 0,
    isDeferred: false,
    nextStep: undefined,
  };
}

// ─────────────────────────────────────────────
// 共享：订单查询 + 回复（orderAgent 与 awaitClarification 复用）
// ─────────────────────────────────────────────
async function queryOrderAndReply(orderId: string): Promise<Partial<CSStateType>> {
  let orderData;
  try {
    orderData = await findOrder(orderId);
  } catch {
    return {
      orderId: undefined,
      orderData: undefined,
      clarifyRounds: 0,
      ambiguousRounds: 0,
      nextStep: undefined,
      messages: [new AIMessage("【模拟查询】订单查询暂时不可用，请稍后重试。")],
    };
  }
  if (!orderData) {
    return {
      orderId: undefined,
      orderData: undefined,
      clarifyRounds: 0,
      ambiguousRounds: 0,
      nextStep: undefined,
      messages: [new AIMessage(`【模拟查询】未找到订单 ${orderId}，请核对订单号。`)],
    };
  }
  const reply =
    `【模拟查询】订单 ${orderData.orderId} 当前状态：${orderData.status}，` +
    `物流信息：${orderData.logistics}，${orderData.eta}。`;
  return {
    orderId,
    orderData,
    clarifyRounds: 0,
    ambiguousRounds: 0,
    nextStep: undefined,
    messages: [new AIMessage(reply)],
  };
}

// ─────────────────────────────────────────────
// 节点 2a：具体订单 Agent（兜底 + 强制澄清）
// ─────────────────────────────────────────────
export async function orderAgent(state: CSStateType): Promise<Partial<CSStateType>> {
  const history = await getTrimmedHistory(state.messages);
  const bound = llm.bindTools([queryOrderTool, askClarificationTool], {
    tool_choice: "required",
    strict: true,
  });

  const resp = await bound.invoke([new SystemMessage(ORDER_AGENT_PROMPT), ...history]);

  const call = resp.tool_calls?.[0];
  if (!call) {
    console.error("[orderAgent] 缺少 tool_call, raw:", resp.content);
    return enterClarify(state, "我需要再确认一下，请问能提供订单号吗？", ["orderId"]);
  }

  if (call.name === "ask_clarification") {
    const args = askClarificationTool.schema.parse(call.args);
    return enterClarify(state, args.question, args.missingFields);
  }

  if (call.name === "query_order") {
    const parsed = queryOrderTool.schema.safeParse(call.args);
    if (!parsed.success) {
      return forceClarify(state, parsed.error.issues.map((i) => i.message).join("；"));
    }
    if (parsed.data.ambiguity.trim()) {
      return forceClarify(state, parsed.data.ambiguity);
    }
    if (parsed.data.confidence < CONFIG.thresholds.orderConfidence) {
      return forceClarify(state, "订单号置信度不足");
    }

    const orderId = parsed.data.orderId;
    const recentHumanMessages = state.messages
      .filter((m) => m.getType() === "human")
      .slice(-2);
    const providedByUser = recentHumanMessages.some(
      (message) =>
        typeof message.content === "string" &&
        (message.content.match(ORDER_EXTRACT_REGEX_GLOBAL) ?? []).some((id) => id === orderId)
    );

    if (!ORDER_FORMAT_REGEX.test(orderId) || !providedByUser) {
      return forceClarify(state, "请提供完整、明确的订单号");
    }

    // ★ P0-2：查询回复后显式去 deferred_gate，继续跑剩余次要意图
    const result = await queryOrderAndReply(orderId);
    return { ...result, nextStep: "deferred_gate" };
  }

  throw new Error(`未预期的工具: ${call.name}`);
}

async function forceClarify(state: CSStateType, reason: string): Promise<Partial<CSStateType>> {
  const history = await getTrimmedHistory(state.messages);
  const bound = llm.bindTools([askClarificationTool], {
    tool_choice: { type: "function", function: { name: "ask_clarification" } },
    strict: true,
  });

  const resp = await bound.invoke([
    new SystemMessage(ORDER_AGENT_PROMPT),
    ...history,
    new SystemMessage(
      `上一次调用 query_order 未通过检查：${reason}。请调用 ask_clarification，并把 orderId 放进 missingFields。`
    ),
  ]);

  const call = resp.tool_calls?.[0];
  if (!call) {
    return enterClarify(state, "请问您要查询的订单号是多少？", ["orderId"]);
  }
  const args = askClarificationTool.schema.parse(call.args);
  return enterClarify(state, args.question, args.missingFields);
}

/**
 * 记录澄清问题，由 awaitClarification 节点执行 interrupt。
 * 澄清轮次只在这里 +1（每次"发起提问"算一轮）。
 * 当前按无效回复次数计数，首次提问从 0 开始；保留上面的历史说明供对照。
 */
function enterClarify(
  state: CSStateType,
  question: string,
  missingFields: string[]
): Partial<CSStateType> {
  const rounds = 0;
  return {
    clarifyRounds: rounds,
    clarificationQuestion: question,
    clarificationFields: missingFields,
    clarificationInput: undefined,
    clarificationAction: undefined,
    clarificationMode: 'order',
    nextStep: undefined,
  };
}

// ─────────────────────────────────────────────
// 澄清话术
// ─────────────────────────────────────────────

/** 首轮兜底话术：正常情况下由 enterClarify 写入的 LLM 话术优先 */
const DEFAULT_CLARIFY_QUESTION = "请提供订单号，我帮您查询（格式如 ORD-123456）。";

/**
 * off_topic 追问模板：LLM 的 ack + 统一的后续引导。
 * 第 1 次 off_topic 问"是否继续查询"，第 2 次起主动递 handoff 台阶。
 */
function buildOffTopicQuestion(ack: string, offTopicCount: number): string {
  const tail =
    offTopicCount >= 2
      ? "需要联系人工客服吗？您也可以直接把订单号发给我继续查询～"
      : "还需要我为您继续查询订单吗？直接把订单号发给我就可以～";
  return `${ack}${tail}`;
}

/** 降级追问话术（LLM 失败 / unclear 时按轮次使用） */
const CLARIFY_REASK = [
  "抱歉，我还没有识别到有效的订单号。请直接发送订单号，格式如 ORD-123456～",
  "可能我暂时没理解您的回复😊 请提供订单号（如 ORD-123456）；也可以回复「取消」结束查询。",
] as const;

// ─────────────────────────────────────────────
// 节点：订单号澄清（三层混合分类 + while 循环 interrupt）
// ─────────────────────────────────────────────

/**
 * 单节点内 while 循环 interrupt：
 * - interrupt() 在恢复时按调用顺序依次返回各轮输入，question 随轮次更新 → 不复读话术
 * - 中间轮次不经过 state，各轮问答累积在 pending 中，终止时一次性写回
 * - ★ P0-2：每个终止分支都显式声明 nextStep 或 system_control，不再落到 classify 兜底
 *
 * 三层分类：
 *   第 1 层 控制流关键词（高精度，命中即执行）
 *   第 2 层 标准单号正则（命中 → order_agent 复查）
 *   第 3 层 LLM 语义兜底（非标准单号 / 未命中关键词的转人工、取消 / 插问）
 *   降级    LLM 失败或 unclear → 按轮次递进追问
 * 以下函数保留旧实现及注释供对照，实际图使用下方的逐轮节点。
 */
async function legacyAwaitClarification(state: CSStateType): Promise<Partial<CSStateType>> {
  const missing = state.clarificationFields;
  let rounds = state.clarifyRounds; // enterClarify 已把"发起首轮提问"计为第 1 轮
  let offTopicCount = 0;
  let question = state.clarificationQuestion ?? DEFAULT_CLARIFY_QUESTION;
  const pending: BaseMessage[] = []; // 累积各轮问答，终止时写回

  // ★ P1 缓存：interrupt 重放时同一输入不重复调用 LLM（幂等 + 防重放分叉）
  const classified = new Map<string, ResumeIntent | null>();

  while (true) {
    const resumeValue = interrupt({ question, missingFields: missing }) as string;
    pending.push(new AIMessage(question), new HumanMessage(resumeValue));

    // ══════ 第 1 层：控制流关键词（高精度快路径）══════
    if (matchHandoffKeyword(resumeValue)) {
      return finishHandoff(pending, "system_control_keyword");
    }
    if (matchCancelKeyword(resumeValue)) {
      // ★ P0-2：取消后直接 review 收尾，不再进 classify
      return finishCancel(pending);
    }

    // ══════ 第 2 层：标准格式订单号 → 交 order_agent 复查 ══════
    const extracted = ORDER_EXTRACT_REGEX.exec(resumeValue);
    if (extracted) {
      return {
        messages: pending,
        clarificationQuestion: undefined,
        clarificationFields: [],
        clarifyRounds: 0,
        nextStep: "order_agent",
      };
    }

    // ══════ 轮次递增 + 上限检查（off_topic 也消耗轮次额度）══════
    rounds++;
    if (rounds > CONFIG.maxClarifyRounds) {
      return finishHandoff(pending, "clarify_loop_exceeded");
    }

    // ══════ 第 3 层：LLM 语义兜底 ══════
    let llmResult: ResumeIntent | null;
    if (classified.has(resumeValue)) {
      llmResult = classified.get(resumeValue)!; // 重放时复用首次判定
    } else {
      llmResult = await classifyResume(resumeValue, question);
      classified.set(resumeValue, llmResult);
    }

    if (llmResult) {
      switch (llmResult.intent) {
        case "order_id": {
          // 非标准格式但确实是订单号（如"我的单号是123456"）。
          // 不走 order_agent：其 providedByUser 检查基于标准格式正则，
          // 非标准单号会被拦截再次澄清，造成死循环 → 这里内联查询。
          if (llmResult.orderId) {
            const result = await queryOrderAndReply(llmResult.orderId);
            return {
              ...result,
              // ★ P0-2：回答完订单状态后去 deferred_gate，不再进 classify 复查
              nextStep: "deferred_gate",
              messages: [...pending, ...(result.messages ?? [])],
              clarificationQuestion: undefined,
              clarificationFields: [],
              clarifyRounds: 0,
            };
          }
          break;
        }

        case "handoff":
          return finishHandoff(pending, "user_request");

        case "cancel":
          return finishCancel(pending);

        case "off_topic": {
          const ack = llmResult.ack ?? "您问的我这边暂时帮不上忙。";
          offTopicCount++;
          question = buildOffTopicQuestion(ack, offTopicCount);
          continue; // 携带新话术进入下一轮 interrupt
        }

        case "unclear":
          break; // 落入下方降级追问
      }
    }

    // ══════ 降级追问：LLM 失败 / unclear → 按轮次递进 ══════
    question = CLARIFY_REASK[Math.min(rounds - 1, CLARIFY_REASK.length - 1)];
  }
}

/** 终止动作：转人工（activeIntent=system_control 由条件边优先路由到 handoff） */
function finishHandoff(pending: BaseMessage[], reason: string): Partial<CSStateType> {
  return {
    messages: pending,
    activeIntent: "system_control",
    handoffReason: reason,
    clarificationQuestion: undefined,
    clarificationFields: [],
    clarifyRounds: 0,
    nextStep: undefined,
  };
}

/** 终止动作：用户取消查询 */
function finishCancel(pending: BaseMessage[]): Partial<CSStateType> {
  return {
    messages: [
      ...pending,
      new AIMessage("好的，已为您取消本次查询。有其他问题随时找我～"),
    ],
    clarificationQuestion: undefined,
    clarificationFields: [],
    clarifyRounds: 0,
    // ★ P0-2：显式去 review 收尾，不再落到 classify
    nextStep: "review",
  };
}

// 每次恢复只写入本轮输入；下一节点处理后再决定是否继续等待。
export function awaitClarification(state: CSStateType): Partial<CSStateType> {
  const question = state.clarificationQuestion ?? DEFAULT_CLARIFY_QUESTION;
  const reply = interrupt({ question, missingFields: state.clarificationFields });
  const input = typeof reply === 'string' ? reply.trim() : '';
  return { messages: [new HumanMessage(input)], clarificationInput: input };
}

export async function handleClarification(state: CSStateType): Promise<Partial<CSStateType>> {
  const input = state.clarificationInput?.trim() ?? '';
  const reset = { clarificationInput: undefined, clarificationQuestion: undefined,
    clarificationFields: [], clarificationMode: 'order' as const, clarifyRounds: 0 };
  const wait = (question: string, mode: CSStateType['clarificationMode'], rounds = 0): Partial<CSStateType> => ({
    clarificationInput: undefined, clarificationQuestion: question, clarificationFields: ['orderId'],
    clarificationAction: 'wait', clarificationMode: mode, clarifyRounds: rounds,
  });
  const cancel = (): Partial<CSStateType> => ({ ...reset, clarificationAction: 'done',
    deferredIntents: [], intentCursor: 0, isDeferred: false,
    messages: [new AIMessage('好的，先不查询了。有需要时随时告诉我。')] });
  const handoff = (): Partial<CSStateType> => ({ ...reset, clarificationAction: 'handoff',
    activeIntent: 'system_control', handoffReason: 'user_request', deferredIntents: [], intentCursor: 0, isDeferred: false });

  const yes = /^(?:是|是的|需要|好的|好|要|可以|确认|麻烦了)[。！!\s]*$/.test(input);
  const no = /^(?:不|不需要|不用|不用了|不必|不要|不了|不是|暂时不需要)[。！!\s]*$/.test(input);
  if (state.clarificationMode === 'offer_handoff' && yes) return handoff();
  if (state.clarificationMode === 'offer_handoff' && no)
    return wait('好的，暂不联系人工。找到订单号后发给我，或回复“取消查询”。', 'order');
  if (state.clarificationMode === 'offer_continue' && no) return cancel();
  if (state.clarificationMode === 'offer_continue' && yes)
    return wait('好的，请发送订单号，例如 ORD-123456。', 'order');

  if (/^(?:不需要|不用|不要|不找|暂时不需要)(?:联系|找|转)?人工(?:客服)?[。！!\s]*$/.test(input))
    return wait('好的，暂不联系人工。找到订单号后发给我，或回复“取消查询”。', 'order');
  if (/^(?:转人工|人工客服|找人工|我要人工|投诉)[。！!\s]*$/.test(input)) return handoff();
  if (/^(?:取消|取消查询|不查了|不用查了|先不查了)[。！!\s]*$/.test(input)) return cancel();
  if (ORDER_EXTRACT_REGEX.test(input)) return { ...reset, clarificationAction: 'order_agent', nextStep: 'order_agent' };
  if ((/订单号|单号|编号/.test(input) && /找不到|忘了|忘记|不知道|不记得|没有/.test(input)) ||
      /^(?:还是|我)?(?:不知道|找不到|不记得)[。！!\s]*$/.test(input))
    return wait('您可以在购物平台的“我的订单”或下单短信中查找订单号。需要联系人工客服吗？', 'offer_handoff');
  if (/天气|下雨|气温|温度|天气预报/.test(input))
    return wait('我无法查询实时天气，建议您查看天气 App。还需要我为您继续查询订单吗？', 'offer_continue');

  const result = await classifyResume(input, state.clarificationQuestion ?? DEFAULT_CLARIFY_QUESTION);
  if (result?.intent === 'handoff') return handoff();
  if (result?.intent === 'cancel') return cancel();
  if (result?.intent === 'order_id')
    return wait('请提供完整订单号，格式例如 ORD-123456。', 'order');
  if (result?.intent === 'off_topic')
    return wait('这个问题我暂时无法确认。您还需要继续查询订单吗？', 'offer_continue');

  const rounds = state.clarifyRounds + 1;
  if (rounds >= CONFIG.maxClarifyRounds) {
    return { ...reset, clarificationAction: 'done', deferredIntents: [], intentCursor: 0, isDeferred: false,
      messages: [new AIMessage('我们先暂停这次查询。找到订单号后可以再告诉我，也可以联系平台人工客服。')] };
  }
  return wait(CLARIFY_REASK[Math.min(rounds - 1, CLARIFY_REASK.length - 1)]!, 'order', rounds);
}

// ─────────────────────────────────────────────
// 节点 2b-1：通用咨询回答
// ─────────────────────────────────────────────
export async function generalAnswer(state: CSStateType): Promise<Partial<CSStateType>> {
  if (state.generalAnswer) return {};
  const history = await getTrimmedHistory(state.messages);
  const bound = llm.bindTools([generalAnswerTool], {
    tool_choice: "required",
    strict: true,
  });

  const resp = await bound.invoke([new SystemMessage(GENERAL_PROMPT), ...history]);

  const call = resp.tool_calls?.[0];
  let answer = "";
  let needsOrder = true;

  if (call) {
    const parsed = generalAnswerTool.schema.safeParse(call.args);
    if (parsed.success) {
      answer = parsed.data.answer;
      needsOrder = parsed.data.needsOrder;
    } else {
      console.error("[generalAnswer] schema 校验失败:", parsed.error.issues, call.args);
      answer = typeof resp.content === "string" ? resp.content : String(resp.content);
    }
  } else {
    console.error("[generalAnswer] 缺少 tool_call, raw:", resp.content);
    answer = typeof resp.content === "string" ? resp.content : String(resp.content);
  }

  if (!answer.trim()) {
    answer = "这类问题需要结合您的具体订单判断。";
  }

  if (!needsOrder || state.orderId) {
    return {
      // ★ P0-3：用完置 null（显式值），不能依赖 undefined 清空
      generalAnswer: null,
      ambiguousRounds: 0,
      messages: [new AIMessage(answer)],
    };
  }
  // needsOrder=true：缓存回答，由条件边路由到 general_await_order 发起 interrupt
  return { generalAnswer: answer };
}

// ─────────────────────────────────────────────
// 节点 2b-2：通用咨询等待单号
// ─────────────────────────────────────────────
export function generalAwaitOrder(state: CSStateType): Partial<CSStateType> {
  if (state.orderId) return {};

  const answer = state.generalAnswer ?? "这类问题需要结合您的具体订单判断。";
  const userReply = interrupt({ question: answer, missingFields: ["orderId"] }) as string;

  if (HANDOFF_KEYWORDS.some((keyword) => userReply.includes(keyword))) {
    return {
      messages: [new AIMessage(answer), new HumanMessage(userReply)],
      // ★ P0-3：显式清空缓存
      generalAnswer: null,
      activeIntent: "system_control",
      handoffReason: "system_control_keyword",
      nextStep: undefined,
    };
  }

  // ★ P0-2：补上取消出口（与 awaitClarification 第 1 层一致）
  if (matchCancelKeyword(userReply)) {
    return {
      messages: [
        new AIMessage(answer),
        new HumanMessage(userReply),
        new AIMessage("好的，已为您取消本次查询。有其他问题随时找我～"),
      ],
      generalAnswer: null,
      nextStep: "review",
    };
  }

  const base = {
    messages: [new AIMessage(answer), new HumanMessage(userReply)],
    // ★ P0-3：无论走哪条后续路径，缓存都已消费完毕，显式置 null
    generalAnswer: null as string | null,
  };
  if (ORDER_EXTRACT_REGEX.test(userReply)) {
    return { ...base, nextStep: "order_agent" as const };
  }
  return { ...base, nextStep: "classify" as const };
}

// ─────────────────────────────────────────────
// 节点 2c：寒暄
// ─────────────────────────────────────────────
export async function greeting(state: CSStateType): Promise<Partial<CSStateType>> {
  const history = await getTrimmedHistory(state.messages, 1024);
  const resp = await llm.invoke([new SystemMessage(GREETING_PROMPT), ...history]);
  return {
    messages: [new AIMessage(String(resp.content))],
    ambiguousRounds: 0,
  };
}

// ─────────────────────────────────────────────
// 节点 2d：非业务
// ─────────────────────────────────────────────
export async function nonBusiness(state: CSStateType): Promise<Partial<CSStateType>> {
  const history = await getTrimmedHistory(state.messages, 1024);
  const resp = await llm.invoke([new SystemMessage(NON_BUSINESS_PROMPT), ...history]);
  return {
    messages: [new AIMessage(String(resp.content))],
    ambiguousRounds: 0,
  };
}

// ─────────────────────────────────────────────
// 节点 2e：模糊澄清
// ─────────────────────────────────────────────
export function ambiguous(state: CSStateType): Partial<CSStateType> {
  const rounds = state.ambiguousRounds + 1;
  if (rounds > CONFIG.maxClarifyRounds) {
    return {
      activeIntent: "system_control",
      handoffReason: "ambiguous_loop_exceeded",
      ambiguousRounds: 0,
    };
  }
  return {
    ambiguousRounds: rounds,
    deferredIntents: [],
    intentCursor: 0,
    isDeferred: false,
    messages: [
      new AIMessage({
        content:
          "抱歉，我还不太确定您的意思。您是想查询订单、处理物流或售后问题吗？可以具体说一下～",
        name: MSG_NAME.ambiguous,
      }),
    ],
  };
}

// ─────────────────────────────────────────────
// 节点 2f：转人工
// ─────────────────────────────────────────────
export function handoff(state: CSStateType): Partial<CSStateType> {
  console.warn(`[handoff] 转人工，原因: ${state.handoffReason ?? "unknown"}`);
  return {
    messages: [
      new AIMessage({
        content: "好的，请通过平台的人工客服渠道联系工作人员。",
        name: MSG_NAME.handoff,
      }),
    ],
    clarifyRounds: 0,
    ambiguousRounds: 0,
  };
}

// ─────────────────────────────────────────────
// 回复审查节点
// ─────────────────────────────────────────────
export function reviewReply(state: CSStateType): Partial<CSStateType> {
  const violations = reviewTurnReplies(getTurnReplies(state.messages));
  if (violations.length > 0) {
    console.error("[reviewReply] 本轮回复不一致:", violations);
  }
  return {};
}

// ─────────────────────────────────────────────
// 节点 3：多标签兜底——串行续跑 deferred 意图
// ─────────────────────────────────────────────
export function resumeDeferred(state: CSStateType): Partial<CSStateType> {
  const nextCursor = state.intentCursor;
  if (nextCursor >= state.deferredIntents.length) {
    return { deferredIntents: [], intentCursor: 0, isDeferred: false };
  }
  const nextIntent = state.deferredIntents[nextCursor]!;
  return {
    activeIntent: nextIntent,
    activeConfidence: 1,
    isDeferred: true,
    intentCursor: nextCursor + 1,
  };
}
