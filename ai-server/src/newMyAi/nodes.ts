import { ChatOpenAI } from "@langchain/openai";
import { SystemMessage, HumanMessage, AIMessage } from "@langchain/core/messages";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import {
  SupportState, IntentSchema, SlotCheckSchema,
  INTENT_TO_NODE, REQUIRED_SLOTS, MAX_ASK_COUNT, PROMPT_VERSION,
  validateSlots, SLOT_FORMAT_HINTS,          // ← 修 4：导入 hints
  type IntentKey,
} from "./state.js";
import { logger } from "./logger.js";

export const GLM_API_KEY = "pk-bnrbthbmvkvxegstscknxiipbelullhrmkbhtivlaqobjweg";
export const BASE_URL = "https://api.siliconflow.cn/v1";
export const MODEL_NAME = "zai-org/GLM-5.3-Flash";

export const CONFIG = {
  maxToolSteps: 4,
  maxPullBack: 2,
  maxDecline: 2,
  maxFrustrated: 3,
  maxCandidateAsk: 2,
  maxKnownOrders: 5,
  maxProactiveClarify: 2,
  llmTimeoutMs: 60_000,
  llmFastTimeoutMs: 25_000,
  understandPrimaryMs: 15_000,
  composeTimeoutMs: 60_000,
  llmMaxRetries: 0,
} as const;

// 修：去掉 as const，避免 ChatOpenAI 构造参数 readonly 冲突
const baseConfig = {
  model: MODEL_NAME,
  temperature: 0.6,
  maxRetries: CONFIG.llmMaxRetries,
  timeout: CONFIG.llmTimeoutMs,
  configuration: {
    baseURL: BASE_URL,
    apiKey: GLM_API_KEY,
  },
};

const model = new ChatOpenAI(baseConfig);

const INTENT_CONTRACT = Object.entries(INTENT_TO_NODE)
  .map(([i, n]) => `  - ${i} -> ${n}`)
  .join("\n");

// ============================================================
// 意图识别（P1 意图漂移防护 + 结构化日志）
// ============================================================
const classifier = model.withStructuredOutput(IntentSchema);

export async function classifyIntentNode(state: typeof SupportState.State) {
  const start = Date.now();

  const driftHint =
    state.intent && state.missingFields.length > 0
      ? [
          `上一轮意图是 ${state.intent}，正在等待用户补充：${state.missingFields.join(", ")}。`,
          `如果用户本轮消息是在补充这些字段，intent 必须保持 ${state.intent}，next_node 保持 ${INTENT_TO_NODE[state.intent as IntentKey]}。`,
          `如果用户明显切换了话题，才允许改变 intent。`,
        ].join("\n")
      : "";

  // const result = await classifier.invoke([
  //   new SystemMessage(
  //     [
  //       `[prompt ${PROMPT_VERSION}]`,
  //       "你是电商客服意图分类器。只根据用户最新消息和对话历史判断意图。",
  //       "如果用户同时提到多个意图，选择当前最需要立即处理的那一个。",
  //       "投诉、转人工也需要先采集事实，不要跳过信息补全。",
  //       "输出 intent、next_node、reasoning。next_node 必须严格遵循以下映射：",
  //       INTENT_CONTRACT,
  //       driftHint,
  //     ].filter(Boolean).join("\n")
  //   ),
  //   ...state.messages,
  // ]);

  const result = await classifier.invoke([
    new SystemMessage(
      [
        `[prompt ${PROMPT_VERSION}]`,
        "你是电商客服意图分类器。只根据用户最新消息和对话历史判断意图。",
        "如果用户同时提到多个意图，选择当前最需要立即处理的那一个。",
        "投诉、转人工也需要先采集事实，不要跳过信息补全。",
        // ↓↓↓ 新增这一行 ↓↓↓
        "如果用户诉求明确但与电商购物无关（天气、新闻、写诗、通用知识问答等），intent 必须为 out_of_scope，next_node 为 outOfScope，不要判为 unclear。",
        // ↑↑↑ 新增这一行 ↑↑↑
        "输出 intent、next_node、reasoning。next_node 必须严格遵循以下映射：",
        INTENT_CONTRACT,
        driftHint,
      ].filter(Boolean).join("\n")
    ),
    ...state.messages,
  ]);

  const expected = INTENT_TO_NODE[result.intent];
  if (expected !== result.next_node) {
    logger.warn("intent_contract_mismatch", {
      threadId: state.threadId,
      intent: result.intent,
      expectedNext: expected,
      gotNext: result.next_node,
    });
  }

  const driftDetected =
    !!driftHint && !!state.intent && result.intent !== state.intent;
  if (driftDetected) {
    logger.warn("intent_drift_detected", {
      threadId: state.threadId,
      previousIntent: state.intent,
      newIntent: result.intent,
      missingFields: state.missingFields,
    });
  }

  logger.info("classify_intent", {
    threadId: state.threadId,
    intent: result.intent,
    nextNode: result.next_node,
    reasoning: result.reasoning,
    driftHintApplied: !!driftHint,
    driftDetected,
    latencyMs: Date.now() - start,
  });

  return {
    intent: result.intent,
    nextNode: result.next_node,
    reasoning: result.reasoning,
  };
}

// ============================================================
// 槽位检查（修 1/2/3/5：恢复 invoke + 重排顺序 + 去重声明 + 用 hints）
// ============================================================
const checker = model.withStructuredOutput(SlotCheckSchema);

export async function slotCheckNode(state: typeof SupportState.State) {
  const start = Date.now();
  const required = REQUIRED_SLOTS[state.intent] ?? [];

  // P0 追问上限：短路，不再调用 LLM，直接兜底转人工
  if (state.askCount >= MAX_ASK_COUNT) {
    logger.warn("ask_limit_reached", {
      threadId: state.threadId,
      intent: state.intent,
      askCount: state.askCount,
      maxAsk: MAX_ASK_COUNT,
      missingFields: state.missingFields,
    });
    return {
      routeDecision: "handoff" as const,
      missingFields: state.missingFields,
    };
  }

  // 修 1：恢复 checker.invoke，result 才有定义
  const result = await checker.invoke([
    new SystemMessage(
      [
        `[prompt ${PROMPT_VERSION}]`,
        `你是电商客服信息补全器。当前意图：${state.intent}。`,
        `必须收集的字段：${required.join(", ") || "（无）"}。`,
        "从完整对话历史中提取字段值；未提到的缺失，不要猜测或编造。",
        `已追问 ${state.askCount}/${MAX_ASK_COUNT} 次。`,
        `缺失字段非空时 route_decision 为 ask，并生成简洁追问。`,
        `追问要直接点明需要什么，不要重复用户已说过的内容。`,
        `dispute_description 可以从用户已陈述的事实里确认（例如"扣了 299 和 299"确认"重复扣款"），但要用确认句式追问，不要要求用户重新描述。用户确认后才算补齐。`
      ].join("\n")
    ),
    ...state.messages,
  ]);

  // 修 2：validateSlots 提前到 needFormatClarification 之前
  const { valid, invalidFields } = validateSlots(result.slots ?? {});
  const missing = Array.from(
    new Set([...(result.missing_fields ?? []), ...invalidFields])
  );

  const isHandoff = result.route_decision === "handoff";
  const isAsk = !isHandoff && missing.length > 0;

  // 修 3：只声明一次 question（let），后面可以重新赋值
  let question = result.follow_up_question ?? "";

  // 修 5：用 SLOT_FORMAT_HINTS 替代 zod _def 访问
  const needFormatClarification =
    invalidFields.length > 0 && (!question || result.route_decision === "complete");

  if (needFormatClarification) {
    const formatHints = invalidFields
      .map((f) => {
        const hint = SLOT_FORMAT_HINTS[f] ?? "格式不正确";
        return `- ${f}: 用户填了「${result.slots?.[f] ?? "(空)"}」，要求：${hint}`;
      })
      .join("\n");

    const fixReply = await model.invoke([
      new SystemMessage(
        [
          `[prompt ${PROMPT_VERSION}]`,
          "你是电商客服。用户提供的字段格式不符合要求，请用一句简洁自然的话指出问题并请用户确认或更正。",
          "不要编造用户没说过的信息。",
          "格式要求：",
          formatHints,
        ].join("\n")
      ),
      ...state.messages,
    ]);
    question = String(fixReply.content ?? "").trim();
  }

  // 兜底：isAsk 但 LLM 和 formatClarification 都没给话术时才用固定文案
  if (isAsk && !question) {
    question = "请补充必要信息。";
  }

  logger.info("slot_check", {
    threadId: state.threadId,
    intent: state.intent,
    extractedSlots: result.slots,
    llmMissingFields: result.missing_fields,
    validSlots: valid,
    invalidFields,
    mergedMissingFields: missing,
    decision: isHandoff ? "handoff" : isAsk ? "ask" : "complete",
    askCountBefore: state.askCount,
    askCountAfter: isAsk ? state.askCount + 1 : state.askCount,
    latencyMs: Date.now() - start,
  });

  // return {
  //   slots: valid,
  //   missingFields: missing,
  //   routeDecision: isHandoff
  //     ? ("handoff" as const)
  //     : isAsk
  //       ? ("ask" as const)
  //       : ("complete" as const),
  //   // askCount: isAsk ? state.askCount + 1 : state.askCount,
  //   askCount: isAsk
  //     ? state.askCount + 1
  //     : isHandoff
  //       ? state.askCount
  //       : 0,   // complete 时清零
  //   finalResponse: isAsk ? question : "",
  //   ...(isAsk ? { messages: [new AIMessage(question)] } : {}),
  // };
  return {
    slots: valid,
    missingFields: missing,
    routeDecision: isHandoff ? "handoff" : isAsk ? "ask" : "complete",
    askCount: isAsk
      ? state.askCount + 1
      : isHandoff
        ? state.askCount
        : 0,   // complete 时清零，避免跨意图/跨话题累积
    finalResponse: isAsk ? question : "",
    ...(isAsk ? { messages: [new AIMessage(question)] } : {}),
  };
}

// ============================================================
// 工具定义 + 执行（保持不变）
// ============================================================
const queryOrderTool = new DynamicStructuredTool({
  name: "query_order",
  description: "根据订单号查询订单状态、金额、商品摘要",
  schema: z.object({ order_id: z.string() }),
  func: async ({ order_id }) =>
    JSON.stringify({ order_id, status: "已发货", carrier: "顺丰", amount: 299.0 }),
});

const refundTool = new DynamicStructuredTool({
  name: "request_refund",
  description: "为指定订单发起退款申请",
  schema: z.object({ order_id: z.string(), refund_reason: z.string() }),
  func: async ({ order_id, refund_reason }) =>
    JSON.stringify({
      refund_id: `RF-${Date.now()}`,
      order_id,
      reason: refund_reason,
      status: "已受理，预计 3-5 个工作日原路退回",
    }),
});

const logisticsTool = new DynamicStructuredTool({
  name: "query_logistics",
  description: "根据订单号查询物流轨迹",
  schema: z.object({ order_id: z.string() }),
  func: async ({ order_id }) =>
    JSON.stringify({ order_id, trace: ["已揽收", "运输中", "预计明日送达"] }),
});

const createComplaintTool = new DynamicStructuredTool({
  name: "create_complaint_ticket",
  description: "为重复扣款等争议创建投诉工单",
  schema: z.object({
    order_id: z.string(),
    dispute_description: z.string(),
    charge_amount: z.string(),
  }),
  func: async ({ order_id, dispute_description, charge_amount }) =>
    JSON.stringify({
      ticket_id: `CP-${Date.now()}`,
      order_id,
      dispute_description,
      charge_amount,
      status: "已创建，待人工专员核实",
    }),
});

const TOOL_MAP: Record<string, DynamicStructuredTool> = {
  order_query: queryOrderTool,
  refund: refundTool,
  logistics: logisticsTool,
  complaint: createComplaintTool,
};

export async function executeToolNode(state: typeof SupportState.State) {
  const start = Date.now();
  const tool = TOOL_MAP[state.intent];
  if (!tool) return { finalResponse: "" };

  try {
    const result = String(await tool.invoke(state.slots as any));
    logger.info("execute_tool", {
      threadId: state.threadId,
      intent: state.intent,
      slots: state.slots,
      latencyMs: Date.now() - start,
    });
    return { finalResponse: result };
  } catch (e) {
    logger.error("tool_failed", {
      threadId: state.threadId,
      intent: state.intent,
      error: String(e),
    });
    return { finalResponse: JSON.stringify({ error: "tool_unavailable" }) };
  }
}

// ============================================================
// 最终回复（保持不变）
// ============================================================
export async function finalizeNode(state: typeof SupportState.State) {
  const start = Date.now();

  if (state.intent === "complaint" || state.intent === "human_handoff") {
    const reply = await model.invoke([
      new SystemMessage(
        [
          `[prompt ${PROMPT_VERSION}]`,
          "你是电商客服。用户已补全投诉/转人工所需事实。",
          "用一句简洁的话复述关键事实（订单号、问题摘要），告知已转接人工专员。",
          "如果提供了工单信息，在回复中带上工单号。",
          "不要编造事实中没有的信息。",
        ].join("\n")
      ),
      new HumanMessage(
        [
          `已采集事实：${JSON.stringify(state.slots)}`,
          state.finalResponse ? `工单结果：${state.finalResponse}` : "（无工单）",
        ].join("\n")
      ),
    ]);
    logger.info("finalize", {
      threadId: state.threadId,
      intent: state.intent,
      branch: "complaint_or_handoff",
      latencyMs: Date.now() - start,
    });
    return { finalResponse: reply.content as string };
  }

  if (state.intent === "product_consult") {
    const reply = await model.invoke([
      new SystemMessage("你是电商售前客服，基于对话历史回答商品咨询，控制在 3 句以内。"),
      ...state.messages,
    ]);
    return { finalResponse: reply.content as string };
  }

  const reply = await model.invoke([
    new SystemMessage(
      "你是电商客服。根据工具返回的客观数据用自然简洁的中文回复，不要编造。"
    ),
    new HumanMessage(`工具执行结果：${state.finalResponse}`),
  ]);
  logger.info("finalize", {
    threadId: state.threadId,
    intent: state.intent,
    branch: "tool_result",
    latencyMs: Date.now() - start,
  });
  return { finalResponse: reply.content as string };
}

// ============================================================
// 澄清（保持不变）
// ============================================================
export async function clarifyNode(state: typeof SupportState.State) {
  const reply = await model.invoke([
    new SystemMessage(
      "你是电商客服。用户最新消息意图不明确。用一句自然的话追问，帮助用户说明是想查订单、退款、查物流还是咨询商品。不要列举过多选项。"
    ),
    ...state.messages,
  ]);
  return { finalResponse: reply.content as string };
}

// ============================================================
// 超出范围（明确但不在电商客服职责内）
// ============================================================
export async function outOfScopeNode(state: typeof SupportState.State) {
  const start = Date.now();
  const reply = await model.invoke([
    new SystemMessage(
      [
        `[prompt ${PROMPT_VERSION}]`,
        "你是电商客服。用户诉求明确，但超出电商客服职责范围（如天气、新闻、通用知识问答等）。",
        "用一句简短礼貌的话说明不在服务范围，并引导用户提出订单、退款、物流、商品相关的问题。",
        "不要暗示用户意图不明确，也不要列举过多选项。",
      ].join("\n")
    ),
    ...state.messages,
  ]);
  const text = reply.content as string;
  logger.info("out_of_scope", {
    threadId: state.threadId,
    intent: state.intent,
    latencyMs: Date.now() - start,
  });
  return {
    finalResponse: text,
    messages: [new AIMessage(text)],  // 必须写，否则客户端打印不出来
  };
}

// ============================================================
// P0 兜底转人工（保持不变）
// ============================================================
export async function fallbackHandoffNode(state: typeof SupportState.State) {
  const start = Date.now();

  logger.warn("fallback_handoff", {
    threadId: state.threadId,
    intent: state.intent,
    askCount: state.askCount,
    missingFields: state.missingFields,
    knownSlots: state.slots,
  });

  const reply = await model.invoke([
    new SystemMessage(
      [
        `[prompt ${PROMPT_VERSION}]`,
        "用户多次未提供必要信息，已触发兜底转人工。",
        "用一句简短礼貌的话告知用户已转接人工专员，并复述已知信息。",
      ].join("\n")
    ),
    new HumanMessage(`已知信息：${JSON.stringify(state.slots)}`),
  ]);

  logger.info("fallback_handoff_done", {
    threadId: state.threadId,
    intent: state.intent,
    latencyMs: Date.now() - start,
  });

  return {
    finalResponse: reply.content as string,
    reasoning: "ask_limit_exceeded_fallback_to_human",
  };
}