import { StateGraph, Annotation, MemorySaver, END, START } from "@langchain/langgraph";
import { ChatOpenAI } from "@langchain/openai";
import { z } from "zod";
import { HumanMessage, AIMessage, SystemMessage } from "@langchain/core/messages";
import { DynamicStructuredTool } from "@langchain/core/tools";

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
  /** 主动澄清总预算 */
  maxProactiveClarify: 2,

  /* ══════════ 超时预算 ══════════ */
  /** planWrite / agentLoop */
  llmTimeoutMs: 60_000,
  /** 意图识别：首轮和精简恢复请求共用总预算。 */
  llmFastTimeoutMs: 25_000,
  understandPrimaryMs: 15_000,
  /** compose */
  composeTimeoutMs: 60_000,

  /** SDK 层不重试：避免与业务层重试叠加 */
  llmMaxRetries: 0,
} as const;

const baseConfig = {
  model: MODEL_NAME,
  temperature: 0.6,
  maxRetries: CONFIG.llmMaxRetries,
  timeout: CONFIG.llmTimeoutMs,
  configuration: {
    baseURL: BASE_URL,
    apiKey: GLM_API_KEY,
  },
} as const;

/** 理解 / 规划 / 工具循环 */
const model = new ChatOpenAI(baseConfig);

// const model = new ChatOpenAI({ model: "gpt-4o-mini", temperature: 0.1 });

// ============================================================
// 1. 显式映射表（契约 + 观测 + 测试基线，不参与路由）
// ============================================================

export const INTENT_TO_NODE = {
  order_query: "slotCheck",
  refund: "slotCheck",
  logistics: "slotCheck",
  complaint: "slotCheck",
  human_handoff: "slotCheck",
  product_consult: "finalize",
  unclear: "clarify",
} as const;

export type IntentKey = keyof typeof INTENT_TO_NODE;
export type NextNode = (typeof INTENT_TO_NODE)[IntentKey];

const INTENT_KEYS = Object.keys(INTENT_TO_NODE) as [IntentKey, ...IntentKey[]];
const NEXT_NODE_KEYS = ["slotCheck", "finalize", "clarify"] as const;

// 每个意图的必采事实字段
export const REQUIRED_SLOTS: Record<string, string[]> = {
  order_query: ["order_id"],
  refund: ["order_id", "refund_reason"],
  logistics: ["order_id"],
  complaint: ["order_id", "dispute_description", "charge_amount"],
  human_handoff: ["handoff_reason"],
  product_consult: [],
  unclear: [],
};

// ============================================================
// 2. State
// ============================================================

const SupportState = Annotation.Root({
  messages: Annotation<Array<HumanMessage | AIMessage>>({
    reducer: (a, b) => a.concat(b),
    default: () => [],
  }),
  intent: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  nextNode: Annotation<NextNode>({
    reducer: (_, b) => b,
    default: () => "clarify",
  }),
  reasoning: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
  slots: Annotation<Record<string, string | null>>({
    reducer: (a, b) => ({ ...a, ...b }),
    default: () => ({}),
  }),
  missingFields: Annotation<string[]>({ reducer: (_, b) => b, default: () => [] }),
  routeDecision: Annotation<"complete" | "ask" | "unclear">({
    reducer: (_, b) => b,
    default: () => "unclear",
  }),
  finalResponse: Annotation<string>({ reducer: (_, b) => b, default: () => "" }),
});

// ============================================================
// 3. 意图识别节点（AI 输出 intent + next_node）
// ============================================================

const IntentSchema = z.object({
  intent: z.enum(INTENT_KEYS).describe("用户当前消息的主要意图"),
  next_node: z.enum(NEXT_NODE_KEYS).describe(
    "根据 intent 选择要流转到的节点，必须与 intent 的映射关系一致"
  ),
  reasoning: z.string().describe("简要说明为什么选择这个意图和节点"),
});

const intentClassifier = model.withStructuredOutput(IntentSchema);

async function classifyIntentNode(state: typeof SupportState.State) {
  const contract = Object.entries(INTENT_TO_NODE)
    .map(([intent, node]) => `  - ${intent} -> ${node}`)
    .join("\n");

  const result = await intentClassifier.invoke([
    new SystemMessage(
      [
        "你是电商客服意图分类器。只根据用户最新消息和对话历史判断意图。",
        "如果用户同时提到多个意图，选择当前最需要立即处理的那一个。",
        "注意：投诉、要求转人工也属于需要先采集事实的意图，不要跳过信息补全。",
        "如果用户仅陈述扣款异常、重复扣款、金额不符等事实，未明确表达 '退款' '退货' '取消订单'等诉求",
        "intent 必须判为 complaint，不得判为 refund。",
        "只有用户明确说出 '我要退款' '申请退款' '退钱' 等诉求时，才判 refund。",
        "输出 intent 和 next_node，必须严格遵循以下映射：",
        contract,
      ].join("\n")
    ),
    ...state.messages,
  ]);

  // 契约校验：只记录，不改路由
  const expected = INTENT_TO_NODE[result.intent];
  if (expected !== result.next_node) {
    console.warn(
      `[intent-contract-mismatch] intent=${result.intent} expected_next=${expected} got=${result.next_node}`
    );
  }

  return {
    intent: result.intent,
    nextNode: result.next_node,
    reasoning: result.reasoning,
    missingFields: [],
    routeDecision: "unclear" as const,
    finalResponse: "",
  };
}

// ============================================================
// 4. 槽位检查节点（事实不清追问）
// ============================================================

const SlotCheckSchema = z.object({
  slots: z.record(z.string(), z.string().nullable()).describe("已从对话中提取到的字段值，未提及的为 null"),
  missing_fields: z.array(z.string()).describe("完成当前意图必须但尚未提供的字段名"),
  route_decision: z.enum(["complete", "ask"]).describe(
    "信息完整可选 complete；有任何缺失字段选 ask"
  ),
  follow_up_question: z.string().nullable().describe(
    "当 route_decision 为 ask 时，生成一句自然、礼貌的追问；complete 时填 null"
  ),
});

const slotChecker = model.withStructuredOutput(SlotCheckSchema);

async function slotCheckNode(state: typeof SupportState.State) {
  const required = REQUIRED_SLOTS[state.intent] ?? [];

  const result = await slotChecker.invoke([
    new SystemMessage(
      [
        `你是电商客服信息补全器。当前意图：${state.intent}。`,
        `该意图必须收集的字段：${required.join(", ") || "（无）"}。`,
        `请从完整对话历史中提取这些字段的值；未提到的字段缺失，不要猜测或编造。`,
        `如果缺失字段非空，route_decision 必须为 ask，并生成一句简洁的追问。`,
        `追问要直接点明需要什么，不要重复用户已经说过的内容。`,
        `字段值必须来自用户明确陈述，不得从事实推断。`,
        `例如：用户说"扣了两笔 299"，charge_amount 可以填"299 和 299"`,
        `但 refund_reason 不得填"重复扣款"——这是推断，必须判缺失并追问。`
      ].join("\n")
    ),
    ...state.messages,
  ]);

  const isAsk = result.route_decision === "ask";
  const question = result.follow_up_question ?? "请补充必要信息。";

  return {
    slots: result.slots ?? {},
    missingFields: result.missing_fields,
    routeDecision: result.route_decision,
    finalResponse: isAsk ? question : "",
    // 缺口 2 修复：追问写回 messages，下一轮 LLM 能看到自己问过什么
    ...(isAsk ? { messages: [new AIMessage(question)] } : {}),
  };
}

// ============================================================
// 5. 工具定义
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

// 缺口 1 修复：TOOL_MAP 注册 complaint
const TOOL_MAP: Record<string, DynamicStructuredTool> = {
  order_query: queryOrderTool,
  refund: refundTool,
  logistics: logisticsTool,
  complaint: createComplaintTool,
};

// ============================================================
// 6. 工具执行节点
// ============================================================

async function executeToolNode(state: typeof SupportState.State) {
  const tool = TOOL_MAP[state.intent];
  if (!tool) {
    // human_handoff 没有工具，直接空结果交给 finalize
    return { finalResponse: "" };
  }

  const result = await tool.invoke(state.slots as any);
  return { finalResponse: String(result) };
}

// ============================================================
// 7. 最终回复节点
// ============================================================

async function finalizeNode(state: typeof SupportState.State) {
  // 投诉 / 转人工：基于已补全事实 + 工具结果生成带上下文的转接话术
  if (state.intent === "complaint" || state.intent === "human_handoff") {
    const reply = await model.invoke([
      new SystemMessage(
        [
          "你是电商客服。用户已补全投诉/转人工所需的事实信息。",
          "请用一句简洁的话复述关键事实（订单号、问题摘要），并告知已转接人工专员。",
          "如果下方提供了工单信息，请在回复中带上工单号。",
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
    return { finalResponse: reply.text, messages: [reply] };
  }

  if (state.intent === "product_consult") {
    const reply = await model.invoke([
      new SystemMessage("你是电商售前客服，基于对话历史回答商品咨询，回答控制在 3 句话以内。"),
      ...state.messages,
    ]);
    return { finalResponse: reply.text, messages: [reply] };
  }

  // order_query / refund / logistics：基于工具结果润色
  const reply = await model.invoke([
    new SystemMessage(
      "你是电商客服。根据工具返回的客观数据，用自然、简洁的中文回复用户。不要编造数据中不存在的信息。"
    ),
    new HumanMessage(`工具执行结果：${state.finalResponse}`),
  ]);
  return { finalResponse: reply.text, messages: [reply] };
}

// ============================================================
// 8. 澄清节点（意图不清时 AI 追问）
// ============================================================

async function clarifyNode(state: typeof SupportState.State) {
  const reply = await model.invoke([
    new SystemMessage(
      "你是电商客服。用户的最新消息意图不明确。请用一句自然的话追问，帮助用户说明是想查订单、退款、查物流还是咨询商品。不要列举过多选项。"
    ),
    ...state.messages,
  ]);
  return { finalResponse: reply.text, messages: [reply] };
}

// ============================================================
// 9. 条件边（纯枚举分发，无业务判断）
// ============================================================

function routeByIntent(state: typeof SupportState.State) {
  // 路由完全由 AI 输出的 next_node 决定
  return state.nextNode;
}

function routeBySlotDecision(state: typeof SupportState.State) {
  return state.routeDecision === "complete" ? "executeTool" : END;
}

// ============================================================
// 10. 组装 StateGraph
// ============================================================

export const graph = new StateGraph(SupportState)
  .addNode("classifyIntent", classifyIntentNode)
  .addNode("slotCheck", slotCheckNode)
  .addNode("executeTool", executeToolNode)
  .addNode("finalize", finalizeNode)
  .addNode("clarify", clarifyNode)
  .addEdge(START, "classifyIntent")
  .addConditionalEdges("classifyIntent", routeByIntent, {
    slotCheck: "slotCheck",
    finalize: "finalize",
    clarify: "clarify",
  })
  .addConditionalEdges("slotCheck", routeBySlotDecision, {
    executeTool: "executeTool",
    [END]: END,
  })
  .addEdge("executeTool", "finalize")
  .addEdge("finalize", END)
  .addEdge("clarify", END)
  .compile({ checkpointer: new MemorySaver() });

// ============================================================
// 11. 调用示例
// ============================================================

async function main() {
  const config = { configurable: { thread_id: "user-42-session-1" } };

  // 第 1 轮：事实不全，应追问
  const r1 = await graph.invoke(
    { messages: [new HumanMessage("订单被扣了两笔，我要投诉")] },
    config
  );
  console.log("[第1轮]", r1.finalResponse);

  // 第 2 轮：补全事实，应创建工单并转人工
  const r2 = await graph.invoke(
    { messages: [new HumanMessage("订单号 SO20261227，扣了 299 和 299")] },
    config
  );
  console.log("[第2轮]", r2.finalResponse);
}

if (require.main === module) main().catch(console.error);
