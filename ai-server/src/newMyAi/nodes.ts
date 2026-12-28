import { ChatOpenAI } from "@langchain/openai";
import { SystemMessage, HumanMessage, AIMessage } from "@langchain/core/messages";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import {
  SupportState, UnderstandSchema,
  REQUIRED_SLOTS, MAX_ASK_COUNT, PROMPT_VERSION, TOOL_INTENTS, SIDE_EFFECT_INTENTS,
  validateSlots, SLOT_FORMAT_HINTS, UNDERSTAND_TIMEOUT_MS,
} from "./state";
import { logger } from "./logger";

export const GLM_API_KEY = "pk-bnrbthbmvkvxegstscknxiipbelullhrmkbhtivlaqobjweg";
export const BASE_URL = "https://api.siliconflow.cn/v1";
// export const MODEL_NAME = "zai-org/GLM-5.3-Flash";
export const MODEL_NAME = "deepseek-ai/DeepSeek-V4.1-Flash";

// 统一模型：timeout 45s（合并后单次调用更长，但只调一次）
const baseConfig = {
  model: MODEL_NAME,
  temperature: 0.1,
  maxRetries: 0,
  timeout: UNDERSTAND_TIMEOUT_MS,   // ← 45s → 60s
  configuration: { baseURL: BASE_URL, apiKey: GLM_API_KEY },
};

const model = new ChatOpenAI(baseConfig);

async function invokeWithRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    // 只对 429/5xx/连接错误重试，timeout 不重试
    if (
      !/timeout/i.test(String(e)) &&
      /429|5\d\d|ECONNRESET|fetch failed/i.test(String(e))
    ) {
      logger.warn("llm_retry", { label, error: String(e).slice(0, 200) });
      return await fn();
    }
    throw e;
  }
}

const understander = model.withStructuredOutput(UnderstandSchema);

// ============================================================
// 合并理解节点（意图 + 槽位 + 决策 + 回复）
// ============================================================
// export async function understandNode(state: typeof SupportState.State) {
//   const start = Date.now();

//   // 追问上限短路：直接转 fallbackHandoff，不调 LLM
//   if (state.askCount >= MAX_ASK_COUNT) {
//     logger.warn("ask_limit_reached", {
//       threadId: state.threadId,
//       intent: state.intent,
//       askCount: state.askCount,
//       missingFields: state.missingFields,
//     });
//     return { routeDecision: "handoff" as const, missingFields: state.missingFields };
//   }

//   // 意图漂移软约束
//   const driftHint =
//     state.intent && state.missingFields.length > 0
//       ? [
//           `上一轮意图是 ${state.intent}，正在等待用户补充：${state.missingFields.join(", ")}。`,
//           `如果用户本轮在补充这些字段，intent 必须保持 ${state.intent}。`,
//           `如果用户明显切换了话题，才允许改变 intent。`,
//         ].join("\n")
//       : "";

//   const formatRules = Object.entries(SLOT_FORMAT_HINTS)
//     .map(([f, hint]) => `  - ${f}: ${hint}`)
//     .join("\n");

//   const result = await invokeWithRetry(
//     () =>
//       understander.invoke([
//         new SystemMessage(
//           [
//             `[prompt ${PROMPT_VERSION}]`,
//             "你是电商客服理解器。一次完成：识别意图 + 提取槽位 + 判断缺失 + 生成回复。",
//             "",
//             "【意图】可选值：",
//             "  order_query / refund / logistics / complaint / human_handoff / product_consult / unclear",
//             "投诉、转人工也需要先采集事实，不跳过信息补全。",
//             "诉求明确但超出电商范围（写诗、天气等），判为 unclear。",
//             "",
//             "【必采字段】",
//             "  order_query: order_id",
//             "  refund: order_id, refund_reason",
//             "  logistics: order_id",
//             "  complaint: order_id, dispute_description, charge_amount",
//             "  human_handoff: 无",
//             "  product_consult / unclear: 无",
//             "",
//             "【字段提取规则】",
//             "字段值只能来自最后一条用户消息。本轮没提到就判缺失。",
//             "只有本轮明确回指（'刚才那个订单''前面那笔'）才允许从历史取最近一次出现的值。",
//             "历史里出现过其他订单号，不能默认当前意图就用那个订单。",
//             "",
//             "【字段格式】",
//             formatRules,
//             "格式不符的字段放进 missing_fields，reply 里指出格式问题。",
//             "",
//             "【route_decision】",
//             "  ask      — 缺字段，reply 是追问话术",
//             "  complete — 字段齐全且需要调工具，reply 留空",
//             "  reply    — 不需要工具（product_consult / unclear），reply 是给用户的回复",
//             "  handoff  — 用户明确要求转人工",
//             "",
//             "【reply 风格】",
//             "口语，1-3 句，不用列表、加粗、编号。",
//             "追问要直接点明需要什么，不重复用户已说过的话。",
//             "不要每轮以'如有问题随时联系'结尾。",
//             "",
//             driftHint,
//           ].filter(Boolean).join("\n")
//         ),
//         ...state.messages,
//       ]),
//     "understand"
//   );

//   // ── 本地校验（格式兜底）──
//   const { valid, invalidFields } = validateSlots(result.slots ?? {});
//   const required = REQUIRED_SLOTS[result.intent] ?? [];
//   const missing = Array.from(
//     new Set([...(result.missing_fields ?? []), ...invalidFields])
//   );

//   // ── 代码兜底：重新判定 decision，不信任模型直接输出 ──
//   const needsTool = TOOL_INTENTS.includes(result.intent);
//   let decision: "ask" | "complete" | "reply" | "handoff";
//   if (result.route_decision === "handoff") {
//     decision = "handoff";
//   } else if (missing.length > 0) {
//     decision = "ask";
//   } else if (needsTool) {
//     decision = "complete";
//   } else if (result.intent === "human_handoff") {
//     decision = "complete"; // human_handoff 走 complete → 路由到 fallbackHandoff
//   } else {
//     decision = "reply"; // product_consult / unclear
//   }

//   // ── 兜底 reply ──
//   let reply = String(result.reply ?? "").trim();

//   // echo 检测
//   const lastUserText =
//     [...state.messages].reverse().find((m) => m instanceof HumanMessage)
//       ?.content?.toString().trim() ?? "";
//   if (reply && lastUserText && reply === lastUserText) {
//     logger.warn("understand_echo", { threadId: state.threadId, reply });
//     reply = "";
//   }

//   // reply 缺失兜底
//   if ((decision === "ask" || decision === "reply") && !reply) {
//     if (decision === "ask" && invalidFields.length > 0) {
//       reply = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；") + "。";
//     } else if (decision === "ask") {
//       reply = "请补充必要信息。";
//     } else {
//       reply = "请问有什么可以帮您？";
//     }
//   }

//   // ── finalSlots：required 显式置 null，防历史残留 ──
//   const finalSlots: Record<string, string | null> = { ...valid };
//   for (const field of required) {
//     if (!(field in finalSlots)) finalSlots[field] = null;
//   }

//   // ── 观测 ──
//   const driftDetected = !!driftHint && !!state.intent && result.intent !== state.intent;
//   if (driftDetected) {
//     logger.warn("intent_drift_detected", {
//       threadId: state.threadId,
//       previousIntent: state.intent,
//       newIntent: result.intent,
//       missingFields: state.missingFields,
//     });
//   }

//   logger.info("understand", {
//     threadId: state.threadId,
//     intent: result.intent,
//     reasoning: result.reasoning,
//     extractedSlots: result.slots,
//     validSlots: finalSlots,
//     invalidFields,
//     mergedMissingFields: missing,
//     modelDecision: result.route_decision,
//     finalDecision: decision,
//     decisionOverridden: result.route_decision !== decision,
//     driftDetected,
//     askCountBefore: state.askCount,
//     askCountAfter: decision === "ask" ? state.askCount + 1 : 0,
//     latencyMs: Date.now() - start,
//   });

//   return {
//     intent: result.intent,
//     reasoning: result.reasoning,
//     slots: finalSlots,
//     missingFields: missing,
//     routeDecision: decision,
//     askCount: decision === "ask" ? state.askCount + 1 : 0,
//     // 只有 ask / reply 路径直接写面向用户的回复
//     ...(decision === "ask" || decision === "reply"
//       ? { messages: [new AIMessage(reply)] }
//       : {}),
//   };
// }


// ============================================================
// 合并理解节点
// ============================================================
export async function understandNode(state: typeof SupportState.State) {
  const start = Date.now();

  if (state.askCount >= MAX_ASK_COUNT) {
    logger.warn("ask_limit_reached", {
      threadId: state.threadId,
      intent: state.intent,
      askCount: state.askCount,
      missingFields: state.missingFields,
    });
    return { routeDecision: "handoff" as const, missingFields: state.missingFields };
  }

  // 显式状态提示：把代码维护的会话状态注入 prompt，帮助 LLM 稳定判断
  const knownSlots = Object.entries(state.slots)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");

   // ↓ 修复 P1：显式注入本轮用户输入，解决 LLM 分不清"本轮"和"上一轮"
  const lastUserText =
    [...state.messages].reverse().find((m) => m instanceof HumanMessage)
      ?.content?.toString().trim() ?? "";

  const lastAssistantText = [...state.messages]
    .reverse()
    .find((m) => m instanceof AIMessage)
    ?.content?.toString().trim() ?? "";


  // const stateBlock = [
  //   `上一轮意图：${state.intent || "（无）"}`,
  //   `待补字段：${state.missingFields.join(", ") || "（无）"}`,
  //   `已采集槽位：${knownSlots || "（无）"}`,
  // ].join("\n");

  const stateBlock = [
    `上一轮意图：${state.intent || "（无）"}`,
    `待补字段：${state.missingFields.join(", ") || "（无）"}`,
    `已采集槽位：${knownSlots || "（无）"}`,
    `等待确认：${state.awaitingConfirmation ? "是（用户在咨询阶段，尚未确认执行）" : "否"}`,
    `上一轮工具结果：${state.toolResult || "（无）"}`,
    `上一轮客服回复：${lastAssistantText || "（无）"}`,
    "",
    "【本轮用户输入】（字段值只能从这一条提取）",
    `"${lastUserText}"`,
  ].join("\n");

  // 格式要求（仅当前意图可能用到的字段）
  const relevantFields = state.intent
    ? REQUIRED_SLOTS[state.intent] ?? []
    : Object.keys(SLOT_FORMAT_HINTS);

  const formatRules = relevantFields
    .filter((f) => SLOT_FORMAT_HINTS[f])
    .map((f) => `  - ${f}: ${SLOT_FORMAT_HINTS[f]}`)
    .join("\n");

  // const formatRules = Object.entries(SLOT_FORMAT_HINTS)
  //   .map(([f, hint]) => `  - ${f}: ${hint}`)
  //   .join("\n");

  const recentMessages = state.messages.slice(-8);

  logger.info("understand_input", {
    threadId: state.threadId,
    totalMessages: state.messages.length,
    sentMessages: recentMessages.length,
    awaitingConfirmation: state.awaitingConfirmation,
  });

  let result: z.infer<typeof UnderstandSchema>;

  try {
    result = await invokeWithRetry(
      () =>
        understander.invoke([
          new SystemMessage(
            [
              `[prompt ${PROMPT_VERSION}]`,
              "你是电商客服理解器。一次完成：意图 + 动作模式 + 槽位提取 + 决策 + 回复。",
              "",
              "【当前会话状态】",
              stateBlock,
              "",
              "【意图 intent】",
              "可选值：order_query / refund / logistics / complaint / human_handoff / product_consult / unclear",
              "投诉、转人工也需先采集事实。超出电商范围（写诗、天气等）判 unclear。",
              "",
              "【动作模式 action_mode】",
              "  inquiry = 询问可行性（\"能不能\"\"可以吗\"\"能退吗\"），此时 route_decision 必须是 reply，不执行",
              "  request = 明确要求执行（\"我要\"\"帮我\"\"申请\"\"确认\"\"给我退\"），可走 complete",
              "  other   = 与执行决策无关（查询 / 投诉陈述 / 咨询 / 澄清 / 补充字段）",
              "示例：能不能退→inquiry；我要退款→request；天气→other；订单被扣了两笔→other",
              "",
              "【等待确认状态规则】",
              "如果 等待确认=是 且本轮 action_mode 不是 request：",
              "  用户还在咨询或补充信息阶段，不要执行操作。",
              "  route_decision 应为 reply，reply 里跟用户确认\"要帮您办理吗？\"。",
              "只有 action_mode=request 时才解除等待确认，走 complete。",
              "",
              "【必采字段】",
              "  order_query / logistics: order_id",
              "  refund: order_id, refund_reason",
              "  complaint: order_id, dispute_description, charge_amount",
              "  human_handoff / product_consult / unclear: 无",
              "",
              "【字段提取】",
              "  字段值只能从【本轮用户输入】里提取，不要从上面的历史消息里抓。",
              "  只有【本轮用户输入】明确回指（\"刚才那个订单\"\"前面那笔\"）才可从历史取最近一次出现的值。",
              "  历史里有其他订单号，不能默认当前意图就用那个订单。",
              "  格式校验由代码负责，你只需原样提取字段值，不要在 reply 里因为格式问题拒绝。",
              "  但如果代码传来的 formatRules 明确说明格式，你可以按 formatRules 判断并追问。",
              "",
              "【字段格式参考】",
              formatRules || "  （当前意图无需格式校验）",
              "【后续追问处理】",
              "如果用户本轮在问上一轮工具结果的后续（\"多久能处理好\"\"到账了吗\"\"进度如何\"\"什么时候能退\"等）：",
              "  - intent 保持上一轮意图",
              "  - route_decision = reply",
              "  - reply 基于「上一轮工具结果」和「上一轮客服回复」给出答案",
              "  - 不要重新调工具，不要说\"处理不了\"，不要追问字段",
              "",
              "【元问题处理】",
              "如果用户问的是对话历史、系统逻辑、你怎么判断的、1+1 等于多少等元问题：",
              "  - intent = unclear",
              "  - route_decision = reply",
              "  - reply 简短说\"这类问题我这边处理不了，我是电商客服，只能帮您查订单/退款/物流\"",
              "  - 不要试图回答元问题，不要声称\"看不到更早的记录\"",
              "",
              "【route_decision】",
              "  ask — 缺字段，reply 是追问话术",
              "  complete — 字段齐全调工具，reply 留空",
              "  reply — 直接回复（咨询 / 澄清 / 退款询问 / 超范围）",
              "  handoff — 用户明确要求转人工",
              "  注意：action_mode=inquiry 时必须是 reply，不是 ask 也不是 complete。",
              "",
              "【reply 风格】口语，1-3 句，不用列表/加粗/编号。追问直接点明需要什么。",
              "  不要每轮以\"如有问题随时联系\"结尾。",
              "  unclear 或超出范围的问题，只回应本问题并引导回电商，不要主动复述历史订单/物流信息。",
            ].join("\n")
          ),
          ...recentMessages,
        ]),
      "understand"
    );
  } catch (e) {
    // ↓ 修复 P1：降级回复，不暴露错误给用户
    logger.error("understand_failed", {
      threadId: state.threadId,
      error: String(e).slice(0, 200),
      intent: state.intent,
      missingFields: state.missingFields,
      totalMessages: state.messages.length,
      latencyMs: Date.now() - start,
    });
    return {
      routeDecision: "reply" as const,
      askCount: state.askCount,
      awaitingConfirmation: state.awaitingConfirmation,
      messages: [new AIMessage(
        // "这个问题我这边处理不了，我是电商客服，只能处理订单、物流、退款这类问题。您有相关需求可以跟我说。"
        "稍等，我这边刚才处理有点卡，麻烦您再发一次刚才的消息～"
      )],
    };
  }

  // const result = await invokeWithRetry(
  //   () =>
  //     understander.invoke([
  //       new SystemMessage(
  //         [
  //           `[prompt ${PROMPT_VERSION}]`,
  //           "你是电商客服理解器。一次完成：意图 + 动作模式 + 槽位提取 + 决策 + 回复。",
  //           "",
  //           "【当前会话状态】",
  //           stateBlock,
  //           "",
  //           "【意图 intent】",
  //           "可选值：order_query / refund / logistics / complaint / human_handoff / product_consult / unclear",
  //           "投诉、转人工也需先采集事实。超出电商范围（写诗、天气等）判 unclear。",
  //           "",
  //           "【动作模式 action_mode】判断用户本轮是在询问还是要求执行：",
  //           "  inquiry = 询问可行性（\"能不能\"\"可以吗\"\"能退吗\"），此时 route_decision 必须是 reply，不执行",
  //           "  request = 明确要求执行（\"我要\"\"帮我\"\"申请\"\"确认\"\"给我退\"），可走 complete",
  //           "  other   = 与执行决策无关（查询 / 投诉陈述 / 咨询 / 澄清）",
  //           "示例：能不能退→inquiry；我要退款→request；天气→other；订单被扣了两笔→other",
  //           "",
  //           "【必采字段】",
  //           "  order_query / logistics: order_id",
  //           "  refund: order_id, refund_reason",
  //           "  complaint: order_id, dispute_description, charge_amount",
  //           "  human_handoff / product_consult / unclear: 无",
  //           "",
  //           "【字段提取】",
  //           "  字段值只能来自本轮用户消息；本轮没提就判缺失。",
  //           "  只有本轮明确回指（\"刚才那个订单\"\"前面那笔\"）才可从 messages 取最近出现的值。",
  //           "  历史里有其他订单号，不能默认当前意图就用那个订单。",
  //           "",
  //           "【字段格式】",
  //           formatRules || "  （当前意图无需格式校验）",
  //           "  格式不符的字段放进 missing_fields，reply 里指出问题。",
  //           "",
  //           "【route_decision】",
  //           "  ask — 缺字段，reply 是追问话术",
  //           "  complete — 字段齐全调工具，reply 留空",
  //           "  reply — 直接回复（咨询 / 澄清 / 退款询问 / 超范围）",
  //           "  handoff — 用户明确要求转人工",
  //           "  注意：action_mode=inquiry 时必须是 reply，不是 ask 也不是 complete。",
  //           "",
  //           "【reply 风格】口语，1-3 句，不用列表/加粗/编号。追问直接点明需要什么。",
  //           "  不要每轮以\"如有问题随时联系\"结尾。",
  //         ].join("\n")
  //       ),
  //       ...recentMessages,
  //     ]),
  //   "understand"
  // );

  // const result = await invokeWithRetry(
  //   () =>
  //     understander.invoke([
  //       new SystemMessage(
  //         [
  //           `[prompt ${PROMPT_VERSION}]`,
  //           "你是电商客服理解器。一次完成：识别意图 + 判断动作模式 + 提取槽位 + 决策 + 生成回复。",
  //           "",
  //           "【当前会话状态（由代码维护，供你参考）】",
  //           stateBlock,
  //           "",
  //           "【意图 intent】可选值：",
  //           "  order_query / refund / logistics / complaint / human_handoff / product_consult / unclear",
  //           "投诉、转人工也需要先采集事实，不跳过信息补全。",
  //           "诉求明确但超出电商范围（写诗、天气等），判为 unclear。",
  //           "",
  //           "【动作模式 action_mode】判断用户本轮表达是在询问还是要求执行：",
  //           "  inquiry — 用户在询问可行性或政策，还在咨询阶段，未决定执行",
  //           "  request — 用户明确要求执行，已下命令",
  //           "  other   — 与执行决策无关（查询、投诉登记、商品咨询、澄清等）",
  //           "",
  //           "边界示例（务必按示例判断，不要把问句判成 request）：",
  //           "  '能不能退款'         → inquiry",
  //           "  '可以退吗'           → inquiry",
  //           "  '能退吗，怎么退'     → inquiry（在问流程）",
  //           "  '行不行啊到底'       → inquiry",
  //           "  '是不是可以退'       → inquiry",
  //           "  '我要退款'           → request",
  //           "  '帮我退一下'         → request",
  //           "  '申请退款'           → request",
  //           "  '确认退款'           → request",
  //           "  '是的，帮我退'       → request",
  //           "  '给我退了'           → request",
  //           "  '订单号OR...到哪了' → other",
  //           "  '订单被扣了两笔'     → other（投诉事由陈述，非执行命令）",
  //           "  '今天天气怎么样'     → other",
  //           "",
  //           "refund 意图下 action_mode 尤其重要：",
  //           "  用户问'能不能退'时必须判 inquiry，此时 route_decision 应为 reply。",
  //           "  只有判 request 时才允许 route_decision=complete 走退款工具。",
  //           "",
  //           "【必采字段】",
  //           "  order_query: order_id",
  //           "  refund: order_id, refund_reason",
  //           "  logistics: order_id",
  //           "  complaint: order_id, dispute_description, charge_amount",
  //           "  human_handoff / product_consult / unclear: 无",
  //           "",
  //           "【字段提取规则】",
  //           "字段值只能来自最后一条用户消息。本轮没提到就判缺失。",
  //           "只有本轮明确回指（'刚才那个订单''前面那笔'）才允许从历史取最近一次出现的值。",
  //           "历史里出现过其他订单号，不能默认当前意图就用那个订单。",
  //           "",
  //           "【字段格式】",
  //           formatRules,
  //           "格式不符的字段放进 missing_fields，reply 里指出格式问题。",
  //           "",
  //           "【route_decision 决策】",
  //           "  ask      — 缺字段需要追问，reply 是追问话术",
  //           "  complete — 字段齐全且要调工具执行，reply 留空",
  //           "  reply    — 直接回复用户（产品咨询 / 澄清 / 退款询问 / 超范围）",
  //           "  handoff  — 用户明确要求转人工",
  //           "",
  //           "注意：action_mode=inquiry 时 route_decision 必须是 reply，不是 ask 也不是 complete。",
  //           "因为用户在咨询阶段，追问字段没有意义，应该先确认用户是否需要办理。",
  //           "",
  //           "【reply 风格】",
  //           "口语，1-3 句，不用列表、加粗、编号。",
  //           "追问要直接点明需要什么，不重复用户已说过的话。",
  //           "inquiry 类的 reply 要说明政策并请用户确认（如'可以退的，您确认要申请吗？'）。",
  //           "不要每轮以'如有问题随时联系'结尾。",
  //         ].join("\n")
  //       ),
  //       ...state.messages,
  //     ]),
  //   "understand"
  // );

  // ── 本地格式校验 ──
  
  const rawSlots = result.intent === "unclear" ? {} : result.slots ?? {};
  const { valid, invalidFields } = validateSlots(rawSlots);

  const required = REQUIRED_SLOTS[result.intent] ?? [];
  // const missing = Array.from(
  //   new Set([...(result.missing_fields ?? []), ...invalidFields])
  // );

  const missing = result.intent === "unclear"
    ? []
    : Array.from(
        new Set([...(result.missing_fields ?? []), ...invalidFields])
      ).filter((f) => !valid[f]);

  // ── 枚举分发：inquiry 类副作用意图强制走 reply ──
  const needsTool = TOOL_INTENTS.includes(result.intent);
  const requiresConfirmation =
    SIDE_EFFECT_INTENTS.includes(result.intent) && result.action_mode === "inquiry";
  
  const waitingConfirm =
    state.awaitingConfirmation &&
    SIDE_EFFECT_INTENTS.includes(result.intent) &&
    result.action_mode !== "request";

  let decision: "ask" | "complete" | "reply" | "handoff";
  if (result.route_decision === "handoff") {
    decision = "handoff";
  } else if (requiresConfirmation || waitingConfirm) {
    // inquiry 类：无论 missing 是否为空，强制 reply（先确认，不执行）
    decision = "reply";
  } else if (missing.length > 0) {
    decision = "ask";
  } else if (needsTool) {
    decision = "complete";
  } else if (result.intent === "human_handoff") {
    decision = "complete"; // → 路由到 fallbackHandoff
  } else {
    decision = "reply"; // product_consult / unclear
  }

  // ── reply 兜底 ──
  let reply = String(result.reply ?? "").trim();

  if (reply && lastUserText && reply === lastUserText) {
    logger.warn("understand_echo", { threadId: state.threadId, reply });
    reply = "";
  }

  if ((decision === "ask" || decision === "reply") && !reply) {
    if (decision === "ask" && invalidFields.length > 0) {
      reply = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；") + "。";
    } else if (decision === "ask") {
      reply = "请补充必要信息。";
    } else if (requiresConfirmation || waitingConfirm) {
      // inquiry 兜底
      reply =
        result.intent === "refund"
          ? "可以申请退款的，您确认一下，我这就帮您提交退款申请？"
          : "请问您需要我帮您处理吗？";
    } else {
      reply = "请问有什么可以帮您？";
    }
  }

  // ── finalSlots：required 显式置 null ──
  const sameIntent = result.intent === state.intent && result.intent !== "unclear";
  const baseSlots = sameIntent ? state.slots : {};
  const finalSlots: Record<string, string | null> = { ...baseSlots, ...valid };
  for (const field of required) {
    if (!(field in finalSlots)) finalSlots[field] = null;
  }
  // const finalSlots: Record<string, string | null> = { ...valid };
  // for (const field of required) {
  //   if (!(field in finalSlots)) finalSlots[field] = null;
  // }

  // ── awaitingConfirmation 状态更新 ──
  // - inquiry 本轮 → true
  // - request 本轮 → false（清除）
  // - other 且上轮 true → 保持 true（用户还在补充信息阶段）
  // - 其他意图（非 SIDE_EFFECT_INTENTS）→ false
  const nextAwaiting = SIDE_EFFECT_INTENTS.includes(result.intent)
    ? (result.action_mode === "inquiry" ||
       (state.awaitingConfirmation && result.action_mode !== "request"))
    : false;

  // ── askCount 更新：意图切换时重置为 1，避免跨意图累积误触发上限 ──
  const nextAskCount =
    decision === "ask"
      ? (result.intent === state.intent ? state.askCount + 1 : 1)
      : 0;

  // ── 观测 ──
  if (result.intent === "refund" && result.action_mode === "request" && decision === "complete" && !state.awaitingConfirmation) {
    logger.info("refund_without_prior_confirmation", {
      threadId: state.threadId,
      lastUserText: lastUserText.slice(0, 100),
    });
  }

  logger.info("understand", {
    threadId: state.threadId,
    intent: result.intent,
    actionMode: result.action_mode,
    reasoning: result.reasoning,
    extractedSlots: result.slots,
    validSlots: finalSlots,
    invalidFields,
    mergedMissingFields: missing,
    modelDecision: result.route_decision,
    finalDecision: decision,
    decisionOverridden: result.route_decision !== decision,
    confirmationRequired: requiresConfirmation,
    waitingConfirm,
    awaitingBefore: state.awaitingConfirmation,
    awaitingAfter: nextAwaiting,
    // askCountBefore: state.askCount,
    // askCountAfter: decision === "ask" ? state.askCount + 1 : 0,
    askCountBefore: state.askCount,
    askCountAfter: nextAskCount,   // ← 用 nextAskCount
    sameIntent,                     // ← 可选：加观测字段
    latencyMs: Date.now() - start,
  });

  return {
    intent: result.intent,
    reasoning: result.reasoning,
    slots: finalSlots,
    missingFields: missing,
    routeDecision: decision,
    // askCount: decision === "ask" ? state.askCount + 1 : 0,
    askCount: nextAskCount,       // ← 用 nextAskCount
    awaitingConfirmation: nextAwaiting,
    ...(decision === "ask" || decision === "reply"
      ? { messages: [new AIMessage(reply)] }
      : {}),
  };
}

// ============================================================
// 工具
// ============================================================
const queryOrderTool = new DynamicStructuredTool({
  name: "query_order",
  description: "根据订单号查询订单状态",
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
  if (!tool) {
    logger.warn("no_tool_for_intent", { threadId: state.threadId, intent: state.intent });
    return { toolResult: "" };
  }

  // 只传当前意图的必采字段
  const intentSlots = Object.fromEntries(
    (REQUIRED_SLOTS[state.intent] ?? []).map((f) => [f, state.slots[f] ?? null])
  );

  try {
    const result = String(await tool.invoke(state.slots as any));
    logger.info("execute_tool", {
      threadId: state.threadId,
      intent: state.intent,
      // slots: state.slots,
      slots: intentSlots,
      latencyMs: Date.now() - start,
    });
    return { toolResult: result };
  } catch (e) {
    logger.error("tool_failed", {
      threadId: state.threadId,
      intent: state.intent,
      error: String(e),
    });
    return { toolResult: JSON.stringify({ error: "tool_unavailable" }) };
  }
}

// ============================================================
// 工具结果润色
// ============================================================
export async function finalizeNode(state: typeof SupportState.State) {
  const start = Date.now();

  // const knownFacts = Object.entries(state.slots)
  //   .filter(([, v]) => v !== null && v !== undefined && v !== "")
  //   .map(([k, v]) => `${k}=${v}`)
  //   .join(", ");

   // 只取当前意图的必采字段，避免历史污染
  const knownFacts = (REQUIRED_SLOTS[state.intent] ?? [])
    .map((f) => [f, state.slots[f]] as const)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");

  const reply = await invokeWithRetry(
    () =>
      model.invoke([
        new SystemMessage(
          [
            `[prompt ${PROMPT_VERSION}]`,
            "你是电商客服。根据下方已知事实和工具返回的客观数据，用一两句口语回复用户。",
            "只提用户关心的关键信息（状态、单号、时间），不要逐个列 JSON 字段。",
            "不要用列表、加粗、编号。不要编造数据中不存在的信息。",
            "只回应本轮意图相关的内容，不要主动关联其他订单或话题。",
          ].join("\n")
        ),
        new HumanMessage(
          [
            `当前意图：${state.intent}`,
            `已知事实：${knownFacts || "（无）"}`,
            `工具执行结果：${state.toolResult}`,
          ].join("\n")
        ),
      ]),
    "finalize"
  );

  const text = String(reply.content ?? "").trim();
  logger.info("finalize", {
    threadId: state.threadId, intent: state.intent,
    knownFacts, latencyMs: Date.now() - start,
  });
  return { messages: [new AIMessage(text)] };
}

// ============================================================
// 兜底转人工（用户主动转人工 / 追问上限触发）
// ============================================================
export async function fallbackHandoffNode(state: typeof SupportState.State) {
  const start = Date.now();

  const isUserRequested = state.intent === "human_handoff";
  logger.warn("fallback_handoff", {
    threadId: state.threadId,
    intent: state.intent,
    askCount: state.askCount,
    trigger: isUserRequested ? "user_requested" : "ask_limit",
    missingFields: state.missingFields,
    knownSlots: state.slots,
  });

  const knownSlots = Object.entries(state.slots)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");

  const prompt = isUserRequested
    ? [
        `[prompt ${PROMPT_VERSION}]`,
        "你是电商客服。用户明确要求转人工。",
        "用一句简短口语确认已转接人工专员。",
        "可以复述已知信息，不要追问，不要用列表。",
      ]
    : [
        `[prompt ${PROMPT_VERSION}]`,
        "你是电商客服。用户多次未提供必要信息，已触发兜底转人工。",
        "用一句简短口语告知已转接人工专员，并复述已知信息。",
        "不要追问，不要再要求用户补充信息——已经交给人工了。",
        "不要用列表、加粗、编号。",
      ];

  const reply = await invokeWithRetry(
    () =>
      model.invoke([
        new SystemMessage(prompt.join("\n")),
        new HumanMessage(
          [
            `已知信息：${knownSlots || "（无）"}`,
            `此前缺失字段：${state.missingFields.join(", ") || "（无）"}`,
            `意图：${state.intent}`,
          ].join("\n")
        ),
      ]),
    "fallback_handoff"
  );

  const text = String(reply.content ?? "").trim();
  logger.info("fallback_handoff_done", {
    threadId: state.threadId,
    intent: state.intent,
    trigger: isUserRequested ? "user_requested" : "ask_limit",
    latencyMs: Date.now() - start,
  });
  return { messages: [new AIMessage(text)] };
}


// import { ChatOpenAI } from "@langchain/openai";
// import { SystemMessage, HumanMessage, AIMessage } from "@langchain/core/messages";
// import { DynamicStructuredTool } from "@langchain/core/tools";
// import { z } from "zod";
// import {
//   SupportState, IntentSchema, SlotCheckSchema,
//   INTENT_TO_NODE, REQUIRED_SLOTS, MAX_ASK_COUNT, PROMPT_VERSION,
//   validateSlots, SLOT_FORMAT_HINTS, type IntentKey,
// } from "./state";
// import { logger } from "./logger";

// export const GLM_API_KEY = "pk-bnrbthbmvkvxegstscknxiipbelullhrmkbhtivlaqobjweg";
// export const BASE_URL = "https://api.siliconflow.cn/v1";
// export const MODEL_NAME = "zai-org/GLM-5.3-Flash";

// // 拆两个模型：分类用 fastModel（25s），生成用 model（60s）
// const baseConfig = {
//   model: MODEL_NAME,
//   temperature: 0.1,                    // ← 结构化输出必须低温
//   maxRetries: 0,
//   configuration: { baseURL: BASE_URL, apiKey: GLM_API_KEY },
// };

// const fastModel = new ChatOpenAI({ ...baseConfig, timeout: 25_000 });
// const model     = new ChatOpenAI({ ...baseConfig, timeout: 60_000 });

// // 业务层一次重试，只对瞬时错误
// async function invokeWithRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
//   try {
//     return await fn();
//   } catch (e) {
//     // if (/timeout|429|5\d\d|ECONNRESET|fetch failed/i.test(String(e))) {
//     //   logger.warn("llm_retry", { label, error: String(e).slice(0, 200) });
//     //   return await fn();
//     // }
//     if (/429|5\d\d|ECONNRESET|fetch failed/i.test(String(e)) && !/timeout/i.test(String(e))) {
//       logger.warn("llm_retry", { label, error: String(e).slice(0, 200) });
//       return await fn();
//     }
//     throw e;
//   }
// }

// const INTENT_CONTRACT = Object.entries(INTENT_TO_NODE)
//   .map(([i, n]) => `  - ${i} -> ${n}`)
//   .join("\n");

// // ============================================================
// // 意图识别
// // ============================================================
// const classifier = fastModel.withStructuredOutput(IntentSchema);

// export async function classifyIntentNode(state: typeof SupportState.State) {
//   const start = Date.now();

//   // P1 意图漂移防护：把上一轮意图和缺失字段注入 prompt
//   const driftHint =
//     state.intent && state.missingFields.length > 0
//       ? [
//           `上一轮意图是 ${state.intent}，正在等待用户补充：${state.missingFields.join(", ")}。`,
//           `如果用户本轮在补充这些字段，intent 必须保持 ${state.intent}，next_node 保持 ${INTENT_TO_NODE[state.intent as IntentKey]}。`,
//           `如果用户明显切换了话题，才允许改变 intent。`,
//         ].join("\n")
//       : "";

//   const result = await invokeWithRetry(
//     () =>
//       classifier.invoke([
//         new SystemMessage(
//           [
//             `[prompt ${PROMPT_VERSION}]`,
//             "你是电商客服意图分类器。只根据用户最新消息判断意图。",
//             "如果用户同时提到多个意图，选择当前最需要立即处理的那一个。",
//             "投诉、转人工也需要先采集事实，不要跳过信息补全。",
//             "输出 intent、next_node、reasoning。next_node 必须严格遵循：",
//             INTENT_CONTRACT,
//             driftHint,
//           ].filter(Boolean).join("\n")
//         ),
//         ...state.messages,
//       ]),
//     "classifyIntent"
//   );

//   const expected = INTENT_TO_NODE[result.intent];
//   if (expected !== result.next_node) {
//     logger.warn("intent_contract_mismatch", {
//       threadId: state.threadId, intent: result.intent,
//       expectedNext: expected, gotNext: result.next_node,
//     });
//   }

//   const driftDetected = !!driftHint && !!state.intent && result.intent !== state.intent;
//   if (driftDetected) {
//     logger.warn("intent_drift_detected", {
//       threadId: state.threadId, previousIntent: state.intent,
//       newIntent: result.intent, missingFields: state.missingFields,
//     });
//   }

//   logger.info("classify_intent", {
//     threadId: state.threadId, intent: result.intent, nextNode: result.next_node,
//     reasoning: result.reasoning, driftHintApplied: !!driftHint,
//     driftDetected, latencyMs: Date.now() - start,
//   });

//   return { intent: result.intent, nextNode: result.next_node, reasoning: result.reasoning };
// }

// // ============================================================
// // 槽位检查
// // ============================================================
// const checker = model.withStructuredOutput(SlotCheckSchema);

// // export async function slotCheckNode(state: typeof SupportState.State) {
// //   const start = Date.now();
// //   const required = REQUIRED_SLOTS[state.intent] ?? [];

// //   // 追问上限：短路，不再调 LLM
// //   if (state.askCount >= MAX_ASK_COUNT) {
// //     logger.warn("ask_limit_reached", {
// //       threadId: state.threadId, intent: state.intent,
// //       askCount: state.askCount, maxAsk: MAX_ASK_COUNT,
// //       missingFields: state.missingFields,
// //     });
// //     return { routeDecision: "handoff" as const, missingFields: state.missingFields };
// //   }

// //   // 把格式要求前置到 prompt，LLM 自己判断格式 → 避免第二次 LLM 调用
// //   const formatRules = required
// //     .filter((f) => SLOT_FORMAT_HINTS[f])
// //     .map((f) => `  - ${f}: ${SLOT_FORMAT_HINTS[f]}`)
// //     .join("\n");

// //   const result = await invokeWithRetry(
// //     () =>
// //       checker.invoke([
// //         new SystemMessage(
// //           [
// //             `[prompt ${PROMPT_VERSION}]`,
// //             `你是电商客服信息补全器。当前意图：${state.intent}。`,
// //             `必须收集的字段：${required.join(", ") || "（无）"}。`,
// //             // 收紧提取范围：只从本轮用户消息提取
// //             "字段值只能来自最后一条用户消息。如果本轮没提到，必须判缺失。",
// //             "只有本轮明确回指历史（如'刚才那个订单''前面那笔'）时，才允许从历史取最近一次出现的值。",
// //             "历史里出现过其他订单号，不能默认当前意图就用那个订单。",
// //             formatRules ? `字段格式要求：\n${formatRules}` : "",
// //             "格式不符的字段要放进 missing_fields，并在 follow_up_question 里指出格式问题。",
// //             `已追问 ${state.askCount}/${MAX_ASK_COUNT} 次。`,
// //             "缺失字段非空时 route_decision 为 ask 并生成简洁追问。",
// //             "追问要直接点明需要什么，不重复用户已说过的内容。",
// //           ].filter(Boolean).join("\n")
// //         ),
// //         ...state.messages,
// //       ]),
// //     "slotCheck"
// //   );

// //   // 代码兜底：validateSlots 拦截 LLM 漏放的格式错误
// //   const { valid, invalidFields } = validateSlots(result.slots ?? {});
// //   const missing = Array.from(
// //     new Set([...(result.missing_fields ?? []), ...invalidFields])
// //   );

// //   const isHandoff = result.route_decision === "handoff";
// //   const isAsk = !isHandoff && missing.length > 0;

// //   let question = result.follow_up_question ?? "";

// //   // LLM 退化检测：把用户原话 echo 回来
// //   const lastUserText =
// //     [...state.messages].reverse().find((m) => m instanceof HumanMessage)
// //       ?.content?.toString().trim() ?? "";
// //   if (question && lastUserText && question.trim() === lastUserText) {
// //     logger.warn("slot_check_echo", { threadId: state.threadId, question });
// //     question = "";
// //   }

// //   // 代码兜底：LLM 没生成追问但 invalidFields 非空 → 用固定模板（不调 LLM）
// //   if (!question && invalidFields.length > 0) {
// //     question = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；") + "。";
// //   }
// //   if (isAsk && !question) question = "请补充必要信息。";

// //   // required 字段显式置 null，防止 state.slots 历史残留
// //   const finalSlots: Record<string, string | null> = { ...valid };
// //   for (const field of required) {
// //     if (!(field in finalSlots)) finalSlots[field] = null;
// //   }

// //   logger.info("slot_check", {
// //     threadId: state.threadId, intent: state.intent,
// //     extractedSlots: result.slots, llmMissingFields: result.missing_fields,
// //     validSlots: finalSlots, invalidFields, mergedMissingFields: missing,
// //     decision: isHandoff ? "handoff" : isAsk ? "ask" : "complete",
// //     askCountBefore: state.askCount, askCountAfter: isAsk ? state.askCount + 1 : state.askCount,
// //     latencyMs: Date.now() - start,
// //   });

// //   return {
// //     slots: finalSlots,
// //     missingFields: missing,
// //     routeDecision: isHandoff ? ("handoff" as const) : isAsk ? ("ask" as const) : ("complete" as const),
// //     // askCount：complete 时重置，避免跨话题累积
// //     askCount: isAsk ? state.askCount + 1 : isHandoff ? state.askCount : 0,
// //     ...(isAsk ? { messages: [new AIMessage(question)] } : {}),
// //   };
// // }



// export async function slotCheckNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const required = REQUIRED_SLOTS[state.intent] ?? [];

//   // ── 追问上限短路（不变）──
//   if (state.askCount >= MAX_ASK_COUNT) {
//     logger.warn("ask_limit_reached", {
//       threadId: state.threadId, intent: state.intent,
//       askCount: state.askCount, maxAsk: MAX_ASK_COUNT,
//       missingFields: state.missingFields,
//     });
//     return { routeDecision: "handoff" as const, missingFields: state.missingFields };
//   }

//   // ── 格式要求（不变）──
//   const formatRules = required
//     .filter((f) => SLOT_FORMAT_HINTS[f])
//     .map((f) => `  - ${f}: ${SLOT_FORMAT_HINTS[f]}`)
//     .join("\n");

//   // ── 改动：只保留最近 4 条消息（含本轮 Human）──
//   // 首轮只有 1 条 HumanMessage，slice(-4) 返回 1 条，安全
//   // 常规轮次返回 [上一轮 AI 追问, 本轮 Human, 再上一轮 AI, 再上一轮 Human]
//   const recentMessages = state.messages.slice(-4);

//   logger.info("slot_check_input", {
//     threadId: state.threadId,
//     totalMessages: state.messages.length,
//     sentMessages: recentMessages.length,   // ← 新增观测字段
//   });

//   const result = await invokeWithRetry(
//     () =>
//       checker.invoke([
//         new SystemMessage(
//           [
//             `[prompt ${PROMPT_VERSION}]`,
//             `你是电商客服信息补全器。当前意图：${state.intent}。`,
//             `必须收集的字段：${required.join(", ") || "（无）"}。`,
//             "字段值只能来自最后一条用户消息。如果本轮没提到，必须判缺失。",
//             "只有本轮明确回指历史（如'刚才那个订单''前面那笔'）时，才允许从历史取最近一次出现的值。",
//             "历史里出现过其他订单号，不能默认当前意图就用那个订单。",
//             formatRules ? `字段格式要求：\n${formatRules}` : "",
//             "格式不符的字段要放进 missing_fields，并在 follow_up_question 里指出格式问题。",
//             `已追问 ${state.askCount}/${MAX_ASK_COUNT} 次。`,
//             "缺失字段非空时 route_decision 为 ask 并生成简洁追问。",
//             "追问要直接点明需要什么，不重复用户已说过的内容。",
//           ].filter(Boolean).join("\n")
//         ),
//         ...recentMessages,     // ← 改这里：state.messages → recentMessages
//       ]),
//     "slotCheck"
//   );

//   // ── 以下不变 ──
//   const { valid, invalidFields } = validateSlots(result.slots ?? {});
//   const missing = Array.from(
//     new Set([...(result.missing_fields ?? []), ...invalidFields])
//   );

//   const isHandoff = result.route_decision === "handoff";
//   const isAsk = !isHandoff && missing.length > 0;

//   let question = result.follow_up_question ?? "";
//   const lastUserText =
//     [...state.messages].reverse().find((m) => m instanceof HumanMessage)
//       ?.content?.toString().trim() ?? "";
//   if (question && lastUserText && question.trim() === lastUserText) {
//     logger.warn("slot_check_echo", { threadId: state.threadId, question });
//     question = "";
//   }
//   if (!question && invalidFields.length > 0) {
//     question = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；") + "。";
//   }
//   if (isAsk && !question) question = "请补充必要信息。";

//   const finalSlots: Record<string, string | null> = { ...valid };
//   for (const field of required) {
//     if (!(field in finalSlots)) finalSlots[field] = null;
//   }

//   logger.info("slot_check", {
//     threadId: state.threadId, intent: state.intent,
//     extractedSlots: result.slots, llmMissingFields: result.missing_fields,
//     validSlots: finalSlots, invalidFields, mergedMissingFields: missing,
//     decision: isHandoff ? "handoff" : isAsk ? "ask" : "complete",
//     askCountBefore: state.askCount, askCountAfter: isAsk ? state.askCount + 1 : state.askCount,
//     latencyMs: Date.now() - start,
//   });

//   return {
//     slots: finalSlots,
//     missingFields: missing,
//     routeDecision: isHandoff ? ("handoff" as const) : isAsk ? ("ask" as const) : ("complete" as const),
//     askCount: isAsk ? state.askCount + 1 : isHandoff ? state.askCount : 0,
//     ...(isAsk ? { messages: [new AIMessage(question)] } : {}),
//   };
// }

// // ============================================================
// // 工具
// // ============================================================
// const queryOrderTool = new DynamicStructuredTool({
//   name: "query_order", description: "根据订单号查询订单状态",
//   schema: z.object({ order_id: z.string() }),
//   func: async ({ order_id }) =>
//     JSON.stringify({ order_id, status: "已发货", carrier: "顺丰", amount: 299.0 }),
// });

// const refundTool = new DynamicStructuredTool({
//   name: "request_refund", description: "为指定订单发起退款申请",
//   schema: z.object({ order_id: z.string(), refund_reason: z.string() }),
//   func: async ({ order_id, refund_reason }) =>
//     JSON.stringify({ refund_id: `RF-${Date.now()}`, order_id, reason: refund_reason, status: "已受理，预计 3-5 个工作日原路退回" }),
// });

// const logisticsTool = new DynamicStructuredTool({
//   name: "query_logistics", description: "根据订单号查询物流轨迹",
//   schema: z.object({ order_id: z.string() }),
//   func: async ({ order_id }) =>
//     JSON.stringify({ order_id, trace: ["已揽收", "运输中", "预计明日送达"] }),
// });

// const createComplaintTool = new DynamicStructuredTool({
//   name: "create_complaint_ticket", description: "为重复扣款等争议创建投诉工单",
//   schema: z.object({ order_id: z.string(), dispute_description: z.string(), charge_amount: z.string() }),
//   func: async ({ order_id, dispute_description, charge_amount }) =>
//     JSON.stringify({ ticket_id: `CP-${Date.now()}`, order_id, dispute_description, charge_amount, status: "已创建，待人工专员核实" }),
// });

// const TOOL_MAP: Record<string, DynamicStructuredTool> = {
//   order_query: queryOrderTool, refund: refundTool,
//   logistics: logisticsTool, complaint: createComplaintTool,
// };

// export async function executeToolNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const tool = TOOL_MAP[state.intent];
//   if (!tool) return { toolResult: "" };
//   try {
//     const result = String(await tool.invoke(state.slots as any));
//     logger.info("execute_tool", {
//       threadId: state.threadId, intent: state.intent,
//       slots: state.slots, latencyMs: Date.now() - start,
//     });
//     return { toolResult: result };
//   } catch (e) {
//     logger.error("tool_failed", { threadId: state.threadId, intent: state.intent, error: String(e) });
//     return { toolResult: JSON.stringify({ error: "tool_unavailable" }) };
//   }
// }

// // ============================================================
// // 最终回复
// // ============================================================
// export async function finalizeNode(state: typeof SupportState.State) {
//   const start = Date.now();

//   if (state.intent === "complaint" || state.intent === "human_handoff") {
//     const reply = await invokeWithRetry(
//       () =>
//         model.invoke([
//           new SystemMessage(
//             [
//               `[prompt ${PROMPT_VERSION}]`,
//               "你是电商客服。用户已补全投诉/转人工所需事实。",
//               "用一句简洁口语复述关键事实，告知已转接人工专员。",
//               "如果下方提供了工单信息，在回复中带上工单号。",
//               "不要用列表、加粗、编号。不要编造事实中没有的信息。",
//             ].join("\n")
//           ),
//           new HumanMessage(
//             [
//               `已采集事实：${JSON.stringify(state.slots)}`,
//               state.toolResult ? `工单结果：${state.toolResult}` : "（无工单）",
//             ].join("\n")
//           ),
//         ]),
//       "finalize_complaint"
//     );
//     const text = String(reply.content ?? "").trim();
//     logger.info("finalize", {
//       threadId: state.threadId, intent: state.intent,
//       branch: "complaint_or_handoff", latencyMs: Date.now() - start,
//     });
//     return { messages: [new AIMessage(text)] };
//   }

//   if (state.intent === "product_consult") {
//     const reply = await invokeWithRetry(
//       () =>
//         model.invoke([
//           new SystemMessage("你是电商售前客服，基于对话历史回答商品咨询，控制在 3 句以内，不用列表。"),
//           ...state.messages,
//         ]),
//       "finalize_consult"
//     );
//     return { messages: [new AIMessage(String(reply.content ?? "").trim())] };
//   }

//   const reply = await invokeWithRetry(
//     () =>
//       model.invoke([
//         new SystemMessage(
//           "你是电商客服。根据工具返回的客观数据用一两句口语回复。只提用户关心的关键信息，不要逐个列 JSON 字段，不要用列表或加粗。"
//         ),
//         new HumanMessage(`查询结果：${state.toolResult}`),
//       ]),
//     "finalize_tool"
//   );
//   const text = String(reply.content ?? "").trim();
//   logger.info("finalize", {
//     threadId: state.threadId, intent: state.intent,
//     branch: "tool_result", latencyMs: Date.now() - start,
//   });
//   return { messages: [new AIMessage(text)] };
// }

// // ============================================================
// // 澄清 / 兜底转人工
// // ============================================================
// export async function clarifyNode(state: typeof SupportState.State) {
//   const reply = await invokeWithRetry(
//     () =>
//       model.invoke([
//         new SystemMessage(
//           "你是电商客服。用户最新消息意图不明确。用一句口语追问，挑两三个相关的问，不要列举菜单式选项，不用列表。"
//         ),
//         ...state.messages,
//       ]),
//     "clarify"
//   );
//   return { messages: [new AIMessage(String(reply.content ?? "").trim())] };
// }

// export async function fallbackHandoffNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   logger.warn("fallback_handoff", {
//     threadId: state.threadId, intent: state.intent,
//     askCount: state.askCount, missingFields: state.missingFields,
//     knownSlots: state.slots,
//   });

//   const knownSlots = Object.entries(state.slots)
//     .filter(([, v]) => v !== null && v !== undefined && v !== "")
//     .map(([k, v]) => `${k}=${v}`)
//     .join(", ");

//   const reply = await invokeWithRetry(
//     () =>
//       model.invoke([
//         new SystemMessage(
//           [
//             `[prompt ${PROMPT_VERSION}]`,
//             "你是电商客服。用户多次未提供必要信息，已触发兜底转人工。",
//             "用一句简短口语告知已转接人工专员，并复述已知信息。",
//             "不要追问任何字段，不要再要求用户补充信息——已经交给人工了。",
//             "不用列表、加粗、编号。",
//           ].join("\n")
//         ),
//         new HumanMessage(
//           [
//             `已知信息：${knownSlots || "（无）"}`,
//             `此前缺失字段：${state.missingFields.join(", ") || "（无）"}`,
//             `意图：${state.intent}`,
//           ].join("\n")
//         ),
//       ]),
//     "fallback_handoff"
//   );
//   const text = String(reply.content ?? "").trim();
//   logger.info("fallback_handoff_done", {
//     threadId: state.threadId, intent: state.intent,
//     latencyMs: Date.now() - start,
//   });
//   return { messages: [new AIMessage(text)], reasoning: "ask_limit_exceeded_fallback_to_human" };
// }