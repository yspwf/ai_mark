import { interrupt } from "@langchain/langgraph";
import {
  HumanMessage,
  SystemMessage,
  AIMessage,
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
  return {
    activeIntent: undefined,
    generalAnswer: undefined,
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
    strict: true, // API 层强制 schema
  });

  const resp = await bound.invoke([
    new SystemMessage(INTENT_PROMPT),
    ...history,
  ]);

  const call = resp.tool_calls?.[0]; // 修复：原代码误写为 resp.s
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
  // 修复：过滤掉次要意图中的 ambiguous，避免续跑时重复追问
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
// 节点 2a：具体订单 Agent（兜底 + 强制澄清）
// ─────────────────────────────────────────────
export async function orderAgent(state: CSStateType): Promise<Partial<CSStateType>> {
  const history = await getTrimmedHistory(state.messages);

  const bound = llm.bindTools([queryOrderTool, askClarificationTool], {
    tool_choice: "required",
    strict: true,
  });

  const resp = await bound.invoke([
    new SystemMessage(ORDER_AGENT_PROMPT),
    ...history,
  ]);

  const call = resp.tool_calls?.[0]; // 修复：原代码误写为 resp.s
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

    // 修复：只检查最近 2 条用户消息，避免几十轮前的无关订单号被当作"本轮明确提供"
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

    const reply = `【模拟查询】订单 ${orderData.orderId} 当前状态：${orderData.status}，物流信息：${orderData.logistics}，${orderData.eta}。`;
    return {
      orderId,
      orderData,
      clarifyRounds: 0,
      ambiguousRounds: 0,
      nextStep: undefined,
      messages: [new AIMessage(reply)],
    };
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

  const call = resp.tool_calls?.[0]; // 修复：原代码误写为 resp.s
  if (!call) {
    return enterClarify(state, "请问您要查询的订单号是多少？", ["orderId"]);
  }

  const args = askClarificationTool.schema.parse(call.args);
  return enterClarify(state, args.question, args.missingFields);
}

/**
 * 记录澄清问题，由单独的节点执行 interrupt，避免恢复时重复调用模型。
 * 修复：澄清轮次只在这里 +1（每次"发起提问"算一轮），
 * awaitClarification 的无效回复分支负责消耗轮次，两处不再重复累加。
 */
function enterClarify(
  state: CSStateType,
  question: string,
  missingFields: string[]
): Partial<CSStateType> {
  const rounds = state.clarifyRounds + 1;

  if (rounds > CONFIG.maxClarifyRounds) {
    return {
      activeIntent: "system_control",
      handoffReason: "clarify_loop_exceeded",
      clarifyRounds: 0,
      nextStep: undefined,
    };
  }

  return {
    clarifyRounds: rounds,
    clarificationQuestion: question,
    clarificationFields: missingFields,
    nextStep: undefined,
  };
}

export function awaitClarification(state: CSStateType): Partial<CSStateType> {
  const question = state.clarificationQuestion ?? "请提供订单号。";
  const userReply = interrupt({
    question,
    missingFields: state.clarificationFields,
  }) as string;

  // 转人工关键词（与 generalAwaitOrder 行为一致）
  if (HANDOFF_KEYWORDS.some((keyword) => userReply.includes(keyword))) {
    return {
      messages: [new AIMessage(question), new HumanMessage(userReply)],
      activeIntent: "system_control",
      handoffReason: "system_control_keyword",
      clarificationQuestion: undefined,
      clarifyRounds: 0,
      nextStep: undefined,
    };
  }

  const needsOrderId = state.clarificationFields.includes("orderId");

  if (needsOrderId && !ORDER_EXTRACT_REGEX.test(userReply)) {
    // 无效回复：保留 clarificationQuestion → 边会把流程路由回本节点再次 interrupt
    // 修复：不再重复追加 AIMessage(question)，问题通过 interrupt payload 再次下发即可
    if (state.clarifyRounds >= CONFIG.maxClarifyRounds) {
      return {
        messages: [new HumanMessage(userReply)],
        activeIntent: "system_control",
        handoffReason: "clarify_loop_exceeded",
        clarificationQuestion: undefined,
        clarifyRounds: 0,
        nextStep: undefined,
      };
    }
    return {
      messages: [new HumanMessage(userReply)],
      clarifyRounds: state.clarifyRounds + 1,
    };
  }

  // 有效回复：清掉澄清状态，交给 nextStep 路由
  return {
    messages: [new AIMessage(question), new HumanMessage(userReply)],
    clarificationQuestion: undefined,
    clarifyRounds: 0,
    nextStep: needsOrderId ? "order_agent" : "classify",
  };
}

// ─────────────────────────────────────────────
// 节点 2b-1：通用咨询回答
// 修复：结构化输出 { answer, needsOrder }，纯政策类问题不再强索订单号
// ─────────────────────────────────────────────
export async function generalAnswer(state: CSStateType): Promise<Partial<CSStateType>> {
  // resume 时如果已有缓存回答，跳过 LLM
  if (state.generalAnswer) return {};

  const history = await getTrimmedHistory(state.messages);

  const bound = llm.bindTools([generalAnswerTool], {
    tool_choice: "required",
    strict: true,
  });

  const resp = await bound.invoke([
    new SystemMessage(GENERAL_PROMPT),
    ...history,
  ]);

  const call = resp.tool_calls?.[0];
  let answer = "";
  let needsOrder = true; // 解析失败时保守处理：仍然索要订单号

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

  // 不需要订单号，或用户已经给过 orderId：直接回答，不 interrupt
  if (!needsOrder || state.orderId) {
    return {
      generalAnswer: undefined,
      ambiguousRounds: 0,
      messages: [new AIMessage(answer)],
    };
  }

  // 需要订单号：只缓存回答，交给 general_await_order 通过 interrupt 提问
  return { generalAnswer: answer };
}

// ─────────────────────────────────────────────
// 节点 2b-2：通用咨询等待单号（纯 interrupt，重跑无副作用）
// ─────────────────────────────────────────────
export function generalAwaitOrder(state: CSStateType): Partial<CSStateType> {
  // 已有 orderId 时直接跳过（防御性分支，正常情况下 general_answer 的条件边已经处理）
  if (state.orderId) return {};

  const answer = state.generalAnswer ?? "这类问题需要结合您的具体订单判断。";

  // 注意：answer 只存在于 interrupt payload 中，
  // 客户端必须渲染 interrupt 数据，否则用户看不到这条回答。
  const userReply = interrupt({
    question: answer,
    missingFields: ["orderId"],
  }) as string;

  // 修复：补充转人工关键词检查，与 awaitClarification 行为一致
  if (HANDOFF_KEYWORDS.some((keyword) => userReply.includes(keyword))) {
    return {
      messages: [new AIMessage(answer), new HumanMessage(userReply)],
      generalAnswer: undefined,
      activeIntent: "system_control",
      handoffReason: "system_control_keyword",
      nextStep: undefined,
    };
  }

  const base = {
    messages: [new AIMessage(answer), new HumanMessage(userReply)],
    generalAnswer: undefined,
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
  const resp = await llm.invoke([
    new SystemMessage(GREETING_PROMPT),
    ...history,
  ]);
  return {
    messages: [new AIMessage(String(resp.content))],
    // 成功处理了一次用户输入，打断"连续模糊"计数
    ambiguousRounds: 0,
  };
}

// ─────────────────────────────────────────────
// 节点 2d：非业务
// ─────────────────────────────────────────────
export async function nonBusiness(state: CSStateType): Promise<Partial<CSStateType>> {
  const history = await getTrimmedHistory(state.messages, 1024);
  const resp = await llm.invoke([
    new SystemMessage(NON_BUSINESS_PROMPT),
    ...history,
  ]);
  return {
    messages: [new AIMessage(String(resp.content))],
    ambiguousRounds: 0,
  };
}

// ─────────────────────────────────────────────
// 节点 2e：模糊澄清
// 修复：使用独立的 ambiguousRounds 跨 turn 计数，不再和订单澄清共用 clarifyRounds
// ─────────────────────────────────────────────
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
//     messages: [
//       new AIMessage(
//         "抱歉，我还不太确定您的意思。您是想查询订单、处理物流或售后问题吗？可以具体说一下～"
//       ),
//     ],
//   };
// }

// ── ambiguous 节点：修复"先说不确定、后又回答" ──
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
    // 本轮以澄清收尾：清空次要意图队列，不再续跑 deferred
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
// export function handoff(state: CSStateType): Partial<CSStateType> {
//   // 修复：handoffReason 输出到日志，便于排障 / 对接人工排队系统
//   console.warn(`[handoff] 转人工，原因: ${state.handoffReason ?? "unknown"}`);
//   return {
//     messages: [new AIMessage("好的，正在为您转接人工客服，请稍候～")],
//     clarifyRounds: 0,
//     ambiguousRounds: 0,
//   };
// }

// ── handoff 节点：消息打标记 ──
export function handoff(state: CSStateType): Partial<CSStateType> {
  console.warn(`[handoff] 转人工，原因: ${state.handoffReason ?? "unknown"}`);
  return {
    messages: [
      new AIMessage({
        content: "好的，正在为您转接人工客服，请稍候～",
        name: MSG_NAME.handoff,
      }),
    ],
    clarifyRounds: 0,
    ambiguousRounds: 0,
  };
}

// ── 新增：本轮结束前的回复审查节点（规则版，不调 LLM） ──
export function reviewReply(state: CSStateType): Partial<CSStateType> {
  const violations = reviewTurnReplies(getTurnReplies(state.messages));
  if (violations.length > 0) {
    // 回复已经产生，这里只告警不修改；接告警系统时可在此上报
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
    isDeferred: true, // 显式标记，intentRoute 据此跳过阈值判断
    intentCursor: nextCursor + 1,
  };
}
