import { interrupt, Command } from "@langchain/langgraph";
import {
  HumanMessage,
  SystemMessage,
  AIMessage,
} from "@langchain/core/messages";
import { llm } from "./llm.js";
import { CONFIG, HANDOFF_KEYWORDS, ORDER_EXTRACT_REGEX, ORDER_FORMAT_REGEX } from "./config.js";
import { getTrimmedHistory } from "./context.js";
import { findOrder } from "./order-repository.js";
import { classifyTool, queryOrderTool, askClarificationTool } from "./tools.js";
import {
  INTENT_PROMPT,
  ORDER_AGENT_PROMPT,
  GENERAL_PROMPT,
  GREETING_PROMPT,
  NON_BUSINESS_PROMPT,
} from "./prompts.js";
import type { CSStateType, Intent } from "./state.js";

// ─────────────────────────────────────────────
// 节点 0：前置规则（最高优先级，不进 LLM）
// ─────────────────────────────────────────────
export function preRoute(state: CSStateType): Partial<CSStateType> {
  const last = state.messages.at(-1);
  const text = typeof last?.content === "string" ? last.content : "";
  if (HANDOFF_KEYWORDS.some((k) => text.includes(k))) {
    return { activeIntent: "system_control", handoffReason: "system_control_keyword" };
  }
  return { activeIntent: undefined, generalAnswer: undefined, clarificationQuestion: undefined, nextStep: undefined };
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

  const call = resp.tool_calls?.[0];
  if (!call) {
    console.error("[classify] tool_call missing, raw:", resp.content);
    return {
      activeIntent: "ambiguous",
      activeConfidence: 0.3,
      deferredIntents: [],
      intentCursor: 0,
    };
  }

  const parsed = classifyTool.schema.parse(call.args);

  // 固定优先级重排，保证确定性（不依赖模型排列顺序）
  const PRIORITY: Intent[] = [
    "business_specific",
    "business_general",
    "greeting",
    "non_business",
    "ambiguous",
  ];
  const sorted = [...parsed.intents].sort(
    (a, b) => PRIORITY.indexOf(a.intent) - PRIORITY.indexOf(b.intent)
  );
  const primary = sorted[0]!;
  const deferred = sorted.slice(1).map((i) => i.intent);

  return {
    intents: parsed.intents,
    activeIntent: primary.intent,
    activeConfidence: primary.confidence,
    deferredIntents: deferred,
    intentCursor: 0,
  };
}

// ─────────────────────────────────────────────
// 节点 2a：具体订单 Agent（兜底 + 强制澄清）
// ─────────────────────────────────────────────
export async function orderAgent(
  state: CSStateType
): Promise<Partial<CSStateType> | Command> {
  const history = await getTrimmedHistory(state.messages);
  const bound = llm.bindTools([queryOrderTool, askClarificationTool], {
    tool_choice: "required",
    strict: true,
  });
  const resp = await bound.invoke([
    new SystemMessage(ORDER_AGENT_PROMPT),
    ...history,
  ]);

  const call = resp.tool_calls?.[0];
  if (!call) {
    console.error("[orderAgent] tool_call missing, raw:", resp.content);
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
    const providedByUser = state.messages.some(message =>
      message.getType() === 'human' && typeof message.content === 'string' &&
      (message.content.match(/ORD-\d{6}(?!\d)/g) ?? []).some(id => id === orderId),
    );
    if (!ORDER_FORMAT_REGEX.test(orderId) || !providedByUser) {
      return forceClarify(state, '请提供完整、明确的订单号');
    }

    let orderData;
    try {
      orderData = await findOrder(orderId);
    } catch {
      return { orderId: undefined, orderData: undefined, clarifyRounds: 0,
        messages: [new AIMessage('【模拟查询】订单查询暂时不可用，请稍后重试。')] };
    }
    if (!orderData) {
      return { orderId: undefined, orderData: undefined, clarifyRounds: 0,
        messages: [new AIMessage(`【模拟查询】未找到订单 ${orderId}，请核对订单号。`)] };
    }
    const reply = `【模拟查询】订单 ${orderData.orderId} 当前状态：${orderData.status}，物流信息：${orderData.logistics}，${orderData.eta}。`;
    return {
      orderId,
      orderData,
      clarifyRounds: 0,
      messages: [new AIMessage(reply)],
    };
  }

  throw new Error(`未预期的工具: ${call.name}`);
}

async function forceClarify(
  state: CSStateType,
  reason: string
): Promise<Partial<CSStateType> | Command> {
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
 * 记录澄清问题，由单独的节点执行 interrupt，避免恢复时重复调用模型。
 */
function enterClarify(
  state: CSStateType,
  question: string,
  missingFields: string[]
): Partial<CSStateType> | Command {
  const rounds = state.clarifyRounds + 1;
  if (rounds > CONFIG.maxClarifyRounds) {
    return {
      activeIntent: "system_control",
      handoffReason: "clarify_loop_exceeded",
      clarifyRounds: 0,
    };
  }

  return {
    clarifyRounds: rounds,
    clarificationQuestion: question,
    clarificationFields: missingFields,
  };
}

export function awaitClarification(state: CSStateType): Partial<CSStateType> {
  const question = state.clarificationQuestion ?? "请提供订单号。";
  const userReply = interrupt({ question, missingFields: state.clarificationFields }) as string;
  if (HANDOFF_KEYWORDS.some((keyword) => userReply.includes(keyword))) {
    return { messages: [new AIMessage(question), new HumanMessage(userReply)], activeIntent: 'system_control', handoffReason: 'system_control_keyword', clarificationQuestion: undefined };
  }
  if (state.clarificationFields.includes('orderId') && !ORDER_EXTRACT_REGEX.test(userReply)) {
    if (state.clarifyRounds >= CONFIG.maxClarifyRounds) {
      return { messages: [new AIMessage(question), new HumanMessage(userReply)], activeIntent: 'system_control', handoffReason: 'clarify_loop_exceeded', clarificationQuestion: undefined };
    }
    return { messages: [new AIMessage(question), new HumanMessage(userReply)], clarifyRounds: state.clarifyRounds + 1 };
  }
  return { messages: [new AIMessage(question), new HumanMessage(userReply)], clarificationQuestion: undefined, clarifyRounds: 0, nextStep: state.clarificationFields.includes('orderId') ? 'order_agent' : 'classify' };
}

// ─────────────────────────────────────────────
// 节点 2b-1：通用咨询回答（LLM 调用，interrupt 之前不重跑的关键）
// ─────────────────────────────────────────────
export async function generalAnswer(
  state: CSStateType
): Promise<Partial<CSStateType>> {
  // resume 时如果已有缓存回答，跳过 LLM
  if (state.generalAnswer) return {};

  const history = await getTrimmedHistory(state.messages);
  const resp = await llm.invoke([
    new SystemMessage(GENERAL_PROMPT),
    ...history,
  ]);
  const answer = typeof resp.content === "string" ? resp.content : String(resp.content);

  // 如果用户已经给过 orderId，直接回答，不 interrupt
  if (state.orderId) {
    return {
      generalAnswer: answer,
      messages: [new AIMessage(answer)],
    };
  }
  return { generalAnswer: answer };
}

// ─────────────────────────────────────────────
// 节点 2b-2：通用咨询等待单号（纯 interrupt，重跑无副作用）
// ─────────────────────────────────────────────
export function generalAwaitOrder(
  state: CSStateType
): Partial<CSStateType> {
  // 已有 orderId 或不需要 interrupt 时直接跳过
  if (state.orderId) return {};

  const answer = state.generalAnswer ?? "这类问题需要结合您的具体订单判断。";
  const userReply = interrupt({
    question: answer,
    missingFields: ["orderId"],
  }) as string;

  const m = userReply.match(ORDER_EXTRACT_REGEX);
  if (m?.[0]) {
    return {
        messages: [
          new AIMessage(answer),
          new HumanMessage(userReply),
        ],
        generalAnswer: undefined,
        nextStep: "order_agent",
    };
  }
  return {
      messages: [
        new AIMessage(answer),
        new HumanMessage(userReply),
      ],
      generalAnswer: undefined,
      nextStep: "classify",
  };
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
  return { messages: [new AIMessage(String(resp.content))] };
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
  return { messages: [new AIMessage(String(resp.content))] };
}

// ─────────────────────────────────────────────
// 节点 2e：模糊澄清
// ─────────────────────────────────────────────
export function ambiguous(state: CSStateType): Partial<CSStateType> {
  const rounds = state.clarifyRounds + 1;
  if (rounds > CONFIG.maxClarifyRounds) {
    return {
      activeIntent: "system_control",
      handoffReason: "ambiguous_loop_exceeded",
      clarifyRounds: 0,
    };
  }
  return {
    clarifyRounds: rounds,
    messages: [
      new AIMessage(
        "抱歉，我还不太确定您的意思。您是想查询订单、处理物流或售后问题吗？可以具体说一下～"
      ),
    ],
  };
}

// ─────────────────────────────────────────────
// 节点 2f：转人工
// ─────────────────────────────────────────────
export function handoff(state: CSStateType): Partial<CSStateType> {
  return {
    messages: [new AIMessage("好的，正在为您转接人工客服，请稍候～")],
  };
}

// ─────────────────────────────────────────────
// 节点 3：多标签兜底——串行续跑 deferred 意图
// ─────────────────────────────────────────────
export function resumeDeferred(
  state: CSStateType
): Partial<CSStateType> | Command {
  const nextCursor = state.intentCursor;
  if (nextCursor >= state.deferredIntents.length) {
    return { deferredIntents: [], intentCursor: 0 };
  }
  const nextIntent = state.deferredIntents[nextCursor]!;
  return {
      activeIntent: nextIntent,
      activeConfidence: 1, // deferred 不重复阈值判断
      intentCursor: nextCursor + 1,
  };
}
