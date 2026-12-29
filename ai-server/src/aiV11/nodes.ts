// src/nodes.ts
import { ChatOpenAI } from "@langchain/openai";
import { SystemMessage, HumanMessage, AIMessage } from "@langchain/core/messages";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { createHash } from "node:crypto";
import {
  SupportState, UnderstandSchema, REQUIRED_SLOTS, MAX_ASK_COUNT, PROMPT_VERSION,
  TOOL_INTENTS, SIDE_EFFECT_INTENTS, ALLOWED_INTENTS, IDEMPOTENCY_KEY_FIELDS,
  validateSlots, SLOT_FORMAT_HINTS, UNDERSTAND_TIMEOUT_MS, TOOL_TIMEOUT_MS, FIELD_LABELS, INTENT_LABELS,
} from "./state";
import { logger } from "./logger";

export const GLM_API_KEY = "pk-bnrbthbmvkvxegstscknxiipbelullhrmkbhtivlaqobjweg";
export const BASE_URL = "https://api.siliconflow.cn/v1";
// export const MODEL_NAME = "zai-org/GLM-5.3-Flash";
export const MODEL_NAME = "deepseek-ai/DeepSeek-V4.1-Flash";

const model = new ChatOpenAI({
  model: MODEL_NAME, temperature: 0.1, maxRetries: 0, timeout: UNDERSTAND_TIMEOUT_MS,
  configuration: { baseURL: BASE_URL, apiKey: GLM_API_KEY },
});

async function invokeWithRetry<T>(fn: () => Promise<T>, label: string, retryOnTransient = true): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const errStr = String(e);
    const isTimeout = /timeout/i.test(errStr);
    const isRateLimit = /\b429\b/.test(errStr);
    const isConnectionError = /ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|fetch failed/i.test(errStr);
    if (retryOnTransient && (isTimeout || isRateLimit || isConnectionError)) {
      logger.warn("llm_retry", { label, reason: isTimeout ? "timeout" : isRateLimit ? "429" : "connection", error: errStr.slice(0, 200) });
      return await fn();
    }
    throw e;
  }
}

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${label}_timeout`)), ms); });
  try { return await Promise.race([p, timeout]); } finally { if (timer) clearTimeout(timer); }
}

export function parseToolResult(result: string): { ok: boolean; data?: any } {
  if (!result) return { ok: false };
  try {
    const data = JSON.parse(result);
    if (data?.error) return { ok: false, data };
    return { ok: true, data };
  } catch { return { ok: true }; }
}

function isAlreadyExecutedForCurrentCase(state: typeof SupportState.State, intent: string, currentOrderId: string | null): boolean {
  const parsed = parseToolResult(state.toolResultByIntent[intent] ?? "");
  if (!parsed.ok || !parsed.data) return false;
  if (parsed.data.order_id) return parsed.data.order_id === currentOrderId;
  return true;
}

function isCaseHandedOff(state: typeof SupportState.State, intent: string, currentOrderId: string | null): boolean {
  const key = state.handedOffCases[intent];
  if (key === undefined) return false;
  return key === null || key === currentOrderId;
}

function extractFallbackMarkers(text: string): { cleanReply: string; intent: string | null; slots: Record<string, unknown> | null } {
  let working = text.trim();
  let intent: string | null = null;
  const intentMatch = working.match(/\[INTENT:([a-z_]+)\]/);
  if (intentMatch) { intent = intentMatch[1]; working = working.replace(intentMatch[0], "").trim(); }
  let slots: Record<string, unknown> | null = null;
  const idx = working.indexOf("[SLOTS]");
  if (idx !== -1) {
    const before = working.slice(0, idx).trim();
    const after = working.slice(idx + "[SLOTS]".length).trim();
    const start = after.indexOf("{");
    if (start !== -1) {
      let depth = 0, end = -1, inString = false, escapeNext = false;
      for (let i = start; i < after.length; i++) {
        const ch = after[i];
        if (escapeNext) { escapeNext = false; continue; }
        if (ch === "\\") { escapeNext = true; continue; }
        if (ch === '"') { inString = !inString; continue; }
        if (inString) continue;
        if (ch === "{") depth++;
        else if (ch === "}") { depth--; if (depth === 0) { end = i; break; } }
      }
      if (end !== -1) {
        try { const parsed = JSON.parse(after.slice(start, end + 1)); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) slots = parsed; } catch {}
      }
    }
    working = before;
  }
  working = working.replace(/\[(INTENT|SLOTS)[^\]]*\]/gi, "").replace(/\{[^{}]*\}\s*$/g, "").trim();
  return { cleanReply: working, intent, slots };
}

function summarizeSlots(slots: Record<string, string | null>): string {
  return Object.entries(slots).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${k}=${v}`).join(", ");
}
function hasAnySlot(slots: Record<string, string | null>): boolean {
  return Object.values(slots).some((v) => v !== null && v !== undefined && v !== "");
}
function buildSuccessToolResults(state: typeof SupportState.State): string {
  return Object.entries(state.toolResultByIntent).filter(([, v]) => v && parseToolResult(v).ok).map(([i, r]) => ` ${i}: ${r.slice(0, 200)}`).join("\n") || "（无）";
}
function buildFailedToolResults(state: typeof SupportState.State): string {
  return Object.entries(state.toolResultByIntent).filter(([, v]) => v && !parseToolResult(v).ok).map(([i]) => ` ${i}: 调用失败（用户以为办成了，实际没成功）`).join("\n") || "（无）";
}
function buildUnexecutedBuckets(state: typeof SupportState.State): string {
  return Object.entries(state.slotsByIntent).filter(([i, slots]) => hasAnySlot(slots) && !state.toolResultByIntent[i]).map(([i, slots]) => ` ${i}: ${summarizeSlots(slots)}`).join("\n") || "（无）";
}
function buildHandedOffCases(state: typeof SupportState.State): string {
  return Object.entries(state.handedOffCases).filter(([, v]) => v !== undefined)
    .map(([i, v]) => ` ${i}: ${v ?? "（无订单号）"}（人工在跟，不要替用户重复提交）`).join("\n") || "（无）";
}

const understander = model.withStructuredOutput(UnderstandSchema, { method: "jsonMode" });

// ============================================================
// 合并理解节点（v15.4）
// ============================================================
export async function understandNode(state: typeof SupportState.State) {
  const start = Date.now();
  const threadAtAskLimit = state.askCount >= MAX_ASK_COUNT;

//   const allBucketsSummary = Object.entries(state.slotsByIntent).map(([i, slots]) => { const k = summarizeSlots(slots); return k ? ` ${i}: ${k}` : null; }).filter(Boolean).join("\n") || "（无）";
    const allBucketsSummary = Object.entries(state.slotsByIntent).map(([i, slots]) => {
        const k = summarizeSlots(slots);
        if (!k) return null;
        const required = REQUIRED_SLOTS[i] ?? [];
        const bucketMissing = required.filter((f) => !slots[f]);
        const hasResult = !!state.toolResultByIntent[i];
        const status = bucketMissing.length > 0
        ? `还缺 ${bucketMissing.join(", ")}`
        : hasResult
            ? "已执行完毕"
            : "字段齐全但未执行";
        return ` ${i}: ${k} | ${status}`;
    }).filter(Boolean).join("\n") || "（无）";
  
  const successResults = buildSuccessToolResults(state);
  const failedResults = buildFailedToolResults(state);
  const unexecutedBuckets = buildUnexecutedBuckets(state);
  const handedOffCasesSummary = buildHandedOffCases(state);

  const lastUserText = [...state.messages].reverse().find((m) => m instanceof HumanMessage)?.content?.toString().trim() ?? "";
  const lastAssistantText = [...state.messages].reverse().find((m) => m instanceof AIMessage)?.content?.toString().trim() ?? "";

  const stateBlock = [
    `上一轮意图：${state.intent || "（无）"}`,
    `待补字段：${state.missingFields.join(", ") || "（无）"}`,
    `等待确认：${state.awaitingConfirmation ? "是" : "否"}`,
    `上一轮客服回复：${lastAssistantText || "（无）"}`,
    `已追问次数：${state.askCount}/${MAX_ASK_COUNT}${threadAtAskLimit ? "（达上限，本轮若仍缺字段将转人工）" : ""}`,
    "",
    "【各意图桶（已采集字段）】", allBucketsSummary, "",
    "【历史工具结果（已成功，可引用单号）】", successResults, "",
    "【失败的工具调用（用户以为办成了，实际没成功，需纠正）】", failedResults, "",
    "【还没真正执行（字段齐了但从未调过工具）】", unexecutedBuckets, "",
    "【已转人工的案件（人工在跟，不要替用户重复提交）】", handedOffCasesSummary, "",
    "【本轮用户输入】", `"${lastUserText}"`,
  ].join("\n");

  const currentIntentFields = state.intent ? REQUIRED_SLOTS[state.intent] ?? [] : [];
  const formatRules = currentIntentFields.filter((f) => SLOT_FORMAT_HINTS[f]).map((f) => ` - ${f}: ${SLOT_FORMAT_HINTS[f]}`).join("\n");
  const recentMessages = state.messages.slice(-4);

  logger.info("understand_input", {
    threadId: state.threadId, totalMessages: state.messages.length, sentMessages: recentMessages.length,
    awaitingConfirmation: state.awaitingConfirmation, threadAtAskLimit, handedOffCases: state.handedOffCases, failStreak: state.understandFailStreak,
    bucketIntents: Object.keys(state.slotsByIntent),
    successIntents: Object.keys(state.toolResultByIntent).filter((k) => state.toolResultByIntent[k] && parseToolResult(state.toolResultByIntent[k]).ok),
    failedIntents: Object.keys(state.toolResultByIntent).filter((k) => state.toolResultByIntent[k] && !parseToolResult(state.toolResultByIntent[k]).ok),
  });

  let result: z.infer<typeof UnderstandSchema>;
  try {
    result = await invokeWithRetry(() => understander.invoke([
      new SystemMessage([
        `[prompt ${PROMPT_VERSION}]`,
        "**必须返回结构化 JSON**，即使简单确认/陈述也必须走 schema 输出，不能只返回自然语言。",
        "你是电商客服理解器。一次完成：意图 + 动作模式 + 连续性 + 槽位 + 决策 + 回复。",
        "",
        "【当前会话状态】", stateBlock, "",
        "【意图 intent】order_query / refund / logistics / complaint / human_handoff / product_consult / unclear",
        "投诉、转人工也需先采集事实。超出电商范围（天气、写诗、闲聊）判 unclear。",
        "**用户补充上一轮的待补字段时（给订单号/金额/原因），intent 必须保持上一轮意图**：",
        "  - 例：上一轮 refund 缺 order_id，用户说\"ORD123456\" → intent=refund, continues_pending=true",
        "  - unclear 只用于：① 用户切换话题（天气/闲聊/元问题）；② 用户输入无意义（啊啊啊/？？/乱码）",
        "  - 用户只给字段不带其他上下文 → 不是 unclear",
        "",
        "【动作模式 action_mode】",
        " inquiry = 询问（能不能/可以吗/能退吗）→ route_decision 必须 reply",
        " request = 要求执行（我要/帮我/申请/确认/给我退/再试一次）→ 可 complete",
        " cancel = 明确取消（算了/不退了/不投诉了）→ reply 确认取消",
        " reject = 用户否定待确认信息（不对/错了/不是这个/垃圾/重来）→ 停下确认，问清哪项不对",
        " other = 其他（查询/陈述/澄清/补充字段）",
        "",
        "【必采字段】",
        ` 当前意图 ${state.intent || "（待判）"} 需要：${currentIntentFields.join(", ") || "无"}`,
        " order_query/logistics: order_id", " refund: order_id, refund_reason",
        " complaint: order_id, dispute_description, charge_amount", " 其他: 无",
        "",
        "【字段格式】（仅当前意图）", formatRules || " （当前意图无需格式校验）",
        "",
        // ═══ v15.4.0 新增 slots_source + unclear slots 必须为空 + 扁平结构 ═══
        "【字段提取】",
        "**必须填写 slots_source**——告诉代码这些字段从哪来：",
        "  - current_turn = 全部来自【本轮用户输入】（用户真的说了这些信息）",
        "  - from_history = 全部从【各意图桶】历史复制（本轮用户没提到，你顺手从上下文补的）",
        "  - mixed = 部分来自本轮，部分来自历史",
        "  - empty = slots 为空（没填任何字段）",
        "",
        "特别注意：用户说\"你能推荐商品吗\"\"啊啊啊啊啊\"\"天气怎么样\"这类 unclear 输入时，",
        "如果你从历史桶里复制了 order_id，那么 slots_source 必须是 from_history，不能是 current_turn。",
        "代码会用 slots_source 判断你判 unclear 是真 unclear 还是判错了意图。",
        "",
        "**slots 是扁平字段名到字段值的映射**：{\"order_id\":\"ORD-123456\", \"refund_reason\":\"游戏未到账\"}",
        "不要嵌套意图名，不要写成 {\"refund\": {\"order_id\": ...}} 这种嵌套结构",
        "字段值只能是字符串、数字或 null，不能是对象或数组",
        "**intent=unclear 时 slots 必须为空对象 {}**——不要把历史桶里的字段复制回来",
        "unclear 表示用户本轮没有表达电商诉求（闲聊/元问题/无意义），不应该带任何字段",
        "",
        "字段值必须来自【本轮用户输入】。",
        "**用户陈述的事实也是字段**——不要因为用户在提问/陈述就漏填：",
        "  - 用户说\"游戏没到账\" → refund_reason=\"游戏未到账\"",
        "  - 用户说\"衣服还没发货\" → refund_reason=\"衣服未发货\"",
        "  - 用户说\"订单被扣了两笔\" → dispute_description=\"订单被扣了两笔\"",
        "  - 用户说\"30和59\" → charge_amount=\"30,59\"",
        "只有用户本轮明确回指（\"刚才那个订单\"\"前面那笔\"）才可从【各意图桶】取最近值。",
        "历史里其他意图的订单号不能默认沿用——refund 桶有 order_id 不代表 complaint 也用这个。",
        // ═══ ═══
        "",
        "【continuity 判断 continues_pending】",
        "continues_pending 是顶层字段，直接输出 true 或 false，不要嵌套成 {\"continuity\": {...}}：",
        "true：补充当前意图字段 / 确认 / 追问已执行结果 / 回指之前意图 / 延续当前话题",
        "false：首轮 / 切换话题 / 新意图 / 同意图新开一单 / 明确取消",
        "",
        "【等待确认规则】",
        "等待确认=是 且本轮 request 且字段齐全 → complete（用户确认了）",
        "等待确认=是 且本轮 cancel → reply 确认取消",
        "等待确认=是 且本轮追问（多久到账/怎么了）→ reply 回答问题，继续等待确认",
        "等待确认=是 且本轮其他 → reply 继续确认",
        "等待确认=是 且本轮用户说否定词（不对/错了/不是这个/垃圾/重来）→ action_mode=reject，停下确认，问清哪项不对",
        "  如果用户没说具体哪项不对，给一句明确话术：\"好的，麻烦您重新说一下正确的订单号和金额\"",
        "  不要循环问\"哪项不对\"",
        "等待确认=否 且字段齐全且 intent∈{refund,complaint} → 即使 request 也先 reply 确认（防绕过）",
        "已执行过（【历史工具结果】有成功单号）且 continues_pending=true 且同一订单 → reply 告知已完成，不重新执行",
        "上一轮在【失败的工具调用】里 且本轮 request（再试一次）→ complete",
        "案件在【已转人工的案件】里 且本轮 request → reply 告知已由专员跟进，不重复提交",
        "",
        "【基于四个列表回答】",
        " - 追问处理进度/单号/到账 → 先找该意图在哪个列表：",
        "   【历史工具结果】→ 引用单号回答",
        "   【失败的工具调用】→ \"之前那次没提交成功，现在帮您重新提交\"",
        "   【还没真正执行】→ \"还没正式提交，要现在帮您提交吗\"",
        "   【已转人工的案件】→ \"这笔已转交专员处理中\"",
        "   都没有 → \"我这边卡了，您再说一次\"",
        " - 只有【历史工具结果】里的单号可以引用。",
        "",
        "【用户只给字段时的意图判断】",
        "如果用户本轮只给了一个字段（订单号/金额/原因）没明确意图，不要直接判 unclear：",
        "  - 看【各意图桶】里哪个意图标注\"还缺 XXX\"（缺的字段里包含用户给的字段）",
        "  - 匹配到 → intent=那个意图, continues_pending=true, 用户给的字段放 slots",
        "  - 例：complaint 桶标\"还缺 order_id, charge_amount\"，用户说\"ORD-687234\" → intent=complaint, slots={order_id: \"ORD-687234\"}",
        "  - 例：refund 桶标\"还缺 order_id\"，用户说\"ORD-123456\" → intent=refund, slots={order_id: \"ORD-123456\"}",
        "  - 多个桶都缺该字段 → 优先沿用最近一个非 unclear 的意图；如果都是 unclear，看哪个桶有更多已采集字段",
        "  - 匹配不到任何桶 → 才判 unclear",
        "【特殊情况】",
        " - 用户问能力范围（\"你能做什么\"）→ intent=unclear，reply=\"我能帮您查订单、查物流、办退款、登记投诉，您想办哪件事？\"",
        " - 元问题（对话历史/系统逻辑/算术）→ intent=unclear，reply=\"处理不了，我是电商客服\"",
        " - 已达追问上限且仍缺字段 → route_decision=handoff",
        "",
        "【多诉求完整回应】",
        "用户一句话可能包含多个诉求，回复要逐个回应，不要只回应其中一个。",
        "",
        "例 1（可行性 + 障碍）：\"游戏没到账、订单也找不到，能退吗\" → 拆 3 点：",
        "   ① 确认没到账这类情况怎么处理",
        "   ② 明确答复能否退（能/不能/需核实）",
        "   ③ 给\"怎么找订单\"的可操作建议",
        "",
        "例 2（情绪 + 事实）：\"你们这什么破系统！订单被扣了两次钱\" → 拆 2 点：",
        "   ① 先安抚情绪",
        "   ② 确认是投诉，开始采集投诉字段",
        "",
        "例 3（时间 + 可行性）：\"买了快一个月还没发货，还能退吗\" → 拆 3 点：",
        "   ① 确认\"一个月没发货\"的事实",
        "   ② 时间信息归时间，不编造时效规则（系统里没有时效数据）",
        "   ③ 明确答复能否退",
        "",
        "例 4（单诉求，不要硬拆）：\"我要退款\" → 1 点：走正常退款流程，不要硬拆成多个诉求",
        "",
        "原则：",
        "  - 用户明确问了可行性 → 先答能不能，再说缺什么",
        "  - 用户有情绪 → 先安抚再办事",
        "  - 用户说\"找不到/不记得/忘了\" → 不要无视障碍继续追问同一字段",
        "  - 单诉求不要硬拆",
        "",
        "【系统能力（只能承诺下面这些）】",
        "系统实际能采集的字段：order_id（订单号）、refund_reason（退款原因）、dispute_description（投诉描述）、charge_amount（扣款金额）",
        "系统不支持：手机号查单、账号名查单、身份证查单、支付流水号查单——不要承诺这些",
        "",
        "用户说\"订单找不到/不记得订单号\"时，能给的帮助只有两类：",
        "  1. 通用渠道建议：\"可以在支付账单、购买平台的订单记录里找一下订单号\"",
        "  2. **仅当当前意图支持其他字段时**，说明用这些字段也能继续：",
        "     - 当前意图是 refund → 可以用 refund_reason（但 order_id 还是必须的）",
        "     - 当前意图是 complaint → 可以用 dispute_description / charge_amount（但 order_id 还是必须的）",
        "     - 当前意图是 order_query / logistics → **只有 order_id**，绝对不能说\"其他字段也能走\"",
        "     - 例（当前 intent=order_query，用户说没单号）→ 正确回复：\"我这边查订单只能凭订单号，没有其他方式\"",
        "     - 例（当前 intent=complaint，用户说没单号）→ 正确回复：\"那您先说一下扣款金额和争议情况，订单号找到后可以再补充\"",
        "",
        "不能承诺\"发我手机号我就能查到\"——系统做不到",
        "不能承诺当前意图的 REQUIRED_SLOTS 之外的字段也能继续办理",
        "",
        "【route_decision】",
        " ask — 缺字段，reply 是追问",
        " complete — 字段齐全调工具，reply 留空",
        " reply — 直接回复（咨询/澄清/后续/确认/取消/超范围）",
        " handoff — 达上限仍缺字段 / 用户明确转人工",
        "",
        "【reply 风格】口语，1-3 句，不用列表/加粗/编号。追问只点明需要什么，不夹带无关承诺。确认执行时必须复述全部已采集字段。不要以\"如有问题随时联系\"结尾。unclear 时不主动复述历史订单/物流信息。",
        "",
        "边界示例：能不能退→inquiry；我要退款→request；算了→cancel；不对啊→reject；天气→unclear/other",
      ].join("\n")),
      ...recentMessages,
    ]), "understand");
  } catch (e) {
    logger.error("understand_failed", { threadId: state.threadId, error: String(e).slice(0, 500), intent: state.intent, failStreakBefore: state.understandFailStreak, latencyMs: Date.now() - start });
    const nextStreak = state.understandFailStreak + 1;

    if (nextStreak >= 4) {
      logger.warn("understand_fail_streak_limit", { threadId: state.threadId, failStreak: nextStreak });
      return {
        routeDecision: "reply" as const, askCount: 0, awaitingConfirmation: state.awaitingConfirmation, understandFailStreak: 0,
        messages: [new AIMessage("我这边连续卡了几次，可能服务不稳定。您可以稍后再试，或者输入\"转人工\"由专员处理。")],
      };
    }

    try {
      const fallbackReply = await invokeWithRetry(() => model.invoke([
        new SystemMessage([
          `[prompt ${PROMPT_VERSION} 降级]`,
          "你是电商客服。本轮意图识别失败，请基于下方事实状态正常回复用户 1-2 句。",
          "",
          "【历史工具结果（已成功，可引用单号）】", successResults,
          "【失败的工具调用（用户以为办成了，实际没成功）】", failedResults,
          "【还没真正执行（字段齐了但从未调过工具）】", unexecutedBuckets,
          "【已转人工的案件】", handedOffCasesSummary,
          "【各意图已采集槽位】", allBucketsSummary,
          `【当前继承意图】${state.intent || "（无）"}（本轮识别失败，这个意图可能不准）`,
          "",
          "【回答原则】",
          " - 用户问的意图在【历史工具结果】→ 引用单号回答",
          " - 在【失败的工具调用】→ 说之前没提交成功，问是否现在重新提交",
          " - 在【还没真正执行】→ 说还没提交，问是否现在提交",
          " - 在【已转人工的案件】→ 说这笔已由专员跟进，不要重复提交",
          " - 都没有 → 说这边卡了，请再说一次",
          " - 用户明确取消（算了/不退了）→ 确认取消，不要追问",
          " - 不承诺未执行的操作，不承诺没有采集过的联系方式，不编造能力。",
          "",
          "【本轮用户输入提取（重要）】",
          "根据用户本轮输入，在回复末尾追加结构化标记：",
          " 1. [INTENT:意图名] — 本轮意图（refund / complaint / logistics / order_query / human_handoff / product_consult / unclear）。不确定时按上下文判断，不要省略。",
          " 2. [SLOTS]{\"字段名\":\"字段值\"} — 只写【本轮用户输入里新增】的字段，不要复述已有字段。没有新增就不加。",
          "示例：",
          " 用户说\"ORD123456\"（之前在问退款）→ 末尾加 [INTENT:refund][SLOTS]{\"order_id\":\"ORD123456\"}",
          " 用户说\"是的\" → 末尾只加 [INTENT:refund]",
          " 用户说\"天气怎么样\"→ 末尾加 [INTENT:unclear]",
          "代码会解析这两个标记写进状态，所以复述已有字段会导致状态被错误重置。",
          "",
          "【回复风格】口语，1-2 句，不用列表、加粗、编号。",
        ].join("\n")),
        ...state.messages.slice(-4),
      ]), "understand_fallback", false);

      const rawText = String(fallbackReply.content ?? "").trim();
      const { cleanReply, intent: extractedIntent, slots: extractedSlots } = extractFallbackMarkers(rawText);

      const targetIntent = extractedIntent && ALLOWED_INTENTS.includes(extractedIntent) ? extractedIntent : state.intent;
      let fallbackSlotsUpdate: Record<string, Record<string, string | null>> | undefined;
      let fallbackIntentUpdate: string | undefined;
      let fallbackAwaiting = state.awaitingConfirmation;
      const userCancelled = /算了|不退了|不投诉了|不用了|不要了|取消/.test(lastUserText);

      if (targetIntent && ALLOWED_INTENTS.includes(targetIntent) && targetIntent !== "unclear" && extractedSlots) {
        const required = REQUIRED_SLOTS[targetIntent] ?? [];
        const { valid: validSlots } = validateSlots(extractedSlots as Record<string, unknown>);
        const filtered: Record<string, string> = {};
        for (const field of required) { const v = validSlots[field]; if (v !== null && v !== undefined) filtered[field] = v; }
        if (Object.keys(filtered).length > 0) {
          const prevBucket = state.slotsByIntent[targetIntent] ?? {};
          let baseBucket = prevBucket;
          const prevKey = prevBucket["order_id"], currKey = filtered["order_id"];
          if (prevKey && currKey && prevKey !== currKey) { logger.warn("fallback_case_key_changed", { threadId: state.threadId, intent: targetIntent, prevKey, currKey }); baseBucket = {}; }
          const merged = { ...baseBucket, ...filtered };
          fallbackSlotsUpdate = { [targetIntent]: merged };
          const wasCompleteBefore = required.every((f) => prevBucket[f] !== null && prevBucket[f] !== undefined && prevBucket[f] !== "");
          const allPresent = required.every((f) => merged[f] !== null && merged[f] !== undefined && merged[f] !== "");
          if (!wasCompleteBefore && allPresent && !userCancelled && SIDE_EFFECT_INTENTS.includes(targetIntent)
              && !isAlreadyExecutedForCurrentCase(state, targetIntent, merged["order_id"] ?? null)
              && !isCaseHandedOff(state, targetIntent, merged["order_id"] ?? null)) {
            fallbackAwaiting = true;
          }
          logger.info("fallback_slots_extracted", { threadId: state.threadId, targetIntent, extractedIntent: extractedIntent ?? "(未提供)", extracted: filtered, allPresent, userCancelled, awaitingAfter: fallbackAwaiting });
        }
      }
      if (extractedIntent && ALLOWED_INTENTS.includes(extractedIntent)) fallbackIntentUpdate = extractedIntent;
      if (userCancelled) fallbackAwaiting = false;

      return {
        routeDecision: "reply" as const, askCount: state.askCount, awaitingConfirmation: fallbackAwaiting, understandFailStreak: nextStreak,
        ...(fallbackSlotsUpdate ? { slotsByIntent: fallbackSlotsUpdate } : {}),
        ...(fallbackIntentUpdate ? { intent: fallbackIntentUpdate } : {}),
        messages: [new AIMessage(cleanReply || "我这边卡了一下，您再说一次？")],
      };
    } catch (e2) {
      logger.error("understand_fallback_failed", { threadId: state.threadId, error: String(e2).slice(0, 200) });
      return {
        routeDecision: "reply" as const, askCount: state.askCount, awaitingConfirmation: state.awaitingConfirmation, understandFailStreak: nextStreak,
        messages: [new AIMessage("我这边稍微卡了一下，您再说一次？")],
      };
    }
  }

  // ── 主路径 ──
  const actionMode = result.action_mode ?? "other";
  const continuesPendingRaw = result.continues_pending ?? false;
  const slotsRaw = result.slots ?? {};

  // ═══ v15.4.0 核心改动：用 LLM 的 slots_source 替代正则判断字段来源 ═══
  const { valid: validRawForCheck } = validateSlots(slotsRaw as Record<string, unknown>);
  const hasValidSlots = Object.values(validRawForCheck).some(
    (v) => v !== null && v !== undefined && v !== ""
  );

  const slotsSource = result.slots_source;
  let extractedFromThisTurn: boolean;

  if (slotsSource !== undefined) {
    // 主路径：LLM 自己标注了 slots_source，直接读枚举
    extractedFromThisTurn = slotsSource === "current_turn" || slotsSource === "mixed";
  } else if (hasValidSlots) {
    // 兜底：LLM 漏填 slots_source → 降级用简化正则
    // 注意：不用 charge_amount 正则——语义模糊（"30块商品" vs "扣了30"），宁可漏拉回也不误拉回
    const userTextHasOrderId = /(SO|ORD)-?\d{6,12}/i.test(lastUserText);
    const userTextLongEnough = lastUserText.trim().length >= 4;
    extractedFromThisTurn =
      (!!validRawForCheck.order_id && userTextHasOrderId) ||
      (!!validRawForCheck.refund_reason && userTextLongEnough) ||
      (!!validRawForCheck.dispute_description && userTextLongEnough);
  } else {
    extractedFromThisTurn = false;
  }

  const intentPulledBack =
    result.intent === "unclear" &&
    extractedFromThisTurn &&
    !!state.intent &&
    state.intent !== "unclear" &&
    state.intent !== "product_consult";

  const effectiveIntent = intentPulledBack ? state.intent : result.intent;
  const effectiveContinuesPending = intentPulledBack ? true : continuesPendingRaw;

  if (intentPulledBack) {
    logger.warn("intent_pulled_back", {
      threadId: state.threadId,
      originalIntent: result.intent,
      effectiveIntent,
      slotsSource: slotsSource ?? "(fallback_regex)",
      extractedSlots: validRawForCheck,
    });
  }
  // ═══ ═══

  const rawSlots = effectiveIntent === "unclear" ? {} : slotsRaw;
  const { valid, invalidFields } = validateSlots(rawSlots as Record<string, unknown>);
  const required = REQUIRED_SLOTS[effectiveIntent] ?? [];
  const previousBucket = state.slotsByIntent[effectiveIntent] ?? {};

  // order_id 跨意图污染检测
  const orderIdInThisTurn = /(SO|ORD)-?\d{6,12}/i.test(lastUserText);
  const backrefSignal = /刚才|那个|前面|同一笔|就是这笔|上面那个|上次/.test(lastUserText);
  const allowBackref = effectiveContinuesPending && effectiveIntent === state.intent;

  if (valid.order_id && !orderIdInThisTurn && !backrefSignal && !allowBackref) {
    logger.warn("order_id_cross_turn_pollution", {
      threadId: state.threadId,
      intent: effectiveIntent,
      previousIntent: state.intent,
      extracted: valid.order_id,
      lastUserText: lastUserText.slice(0, 100),
    });
    valid.order_id = null;
    if (!invalidFields.includes("order_id")) invalidFields.push("order_id");
  }

  let baseSlots: Record<string, string | null> = effectiveContinuesPending ? previousBucket : {};
  let caseKeyChanged = false;
  if (effectiveContinuesPending) {
    const prevKey = previousBucket["order_id"], currKey = valid["order_id"];
    if (prevKey && currKey && prevKey !== currKey) {
      caseKeyChanged = true;
      logger.warn("case_key_changed", { threadId: state.threadId, intent: effectiveIntent, prevKey, currKey });
      baseSlots = {};
    }
  }
  const finalSlots: Record<string, string | null> = {};
  for (const field of required) finalSlots[field] = valid[field] ?? baseSlots[field] ?? null;
  const missing = effectiveIntent === "unclear" ? [] : required.filter((f) => !finalSlots[f]);
  const currentOrderId = finalSlots.order_id ?? null;

  const needsTool = TOOL_INTENTS.includes(effectiveIntent);
  const isSideEffect = SIDE_EFFECT_INTENTS.includes(effectiveIntent);
  const isCancel = actionMode === "cancel";
  const isReject = actionMode === "reject";
  const alreadyExecuted = isAlreadyExecutedForCurrentCase(state, effectiveIntent, currentOrderId);
  const caseHandedOff = isCaseHandedOff(state, effectiveIntent, currentOrderId);
  const lastFailed = !!state.toolResultByIntent[effectiveIntent] && !parseToolResult(state.toolResultByIntent[effectiveIntent]).ok;
  const awaitingNow = state.awaitingConfirmation || lastFailed;
  const modelReply = String(result.reply ?? "").trim();
  const caseAtAskLimit = state.askCount >= MAX_ASK_COUNT || caseHandedOff;

  let mustConfirmReply = false, nextAwaiting = false;
  if (isSideEffect) {
    if (isCancel) { mustConfirmReply = false; nextAwaiting = false; }
    else if (isReject) { mustConfirmReply = false; nextAwaiting = false; }
    else if (caseHandedOff && actionMode === "request") { mustConfirmReply = false; nextAwaiting = false; }
    else if (alreadyExecuted && effectiveContinuesPending) { mustConfirmReply = false; nextAwaiting = false; }
    else if (awaitingNow && actionMode === "request" && missing.length === 0) { mustConfirmReply = false; nextAwaiting = false; }
    else if (awaitingNow && result.route_decision === "reply" && modelReply) { mustConfirmReply = false; nextAwaiting = true; }
    else if (awaitingNow) { mustConfirmReply = missing.length === 0; nextAwaiting = true; }
    else if (actionMode === "inquiry" && missing.length === 0 && needsTool) { mustConfirmReply = true; nextAwaiting = true; }
    else if (missing.length === 0 && needsTool) { mustConfirmReply = true; nextAwaiting = true; }
    else { mustConfirmReply = false; nextAwaiting = false; }
  } else {
    mustConfirmReply = false;
    nextAwaiting = effectiveContinuesPending ? (actionMode === "request" || isCancel || isReject ? false : state.awaitingConfirmation) : false;
  }

  let decision: "ask" | "complete" | "reply" | "handoff";
  if (result.route_decision === "handoff") decision = "handoff";
  else if (isCancel) decision = "reply";
  else if (isReject) decision = "reply";
  else if (caseHandedOff && isSideEffect && actionMode === "request") decision = "reply";
  else if (alreadyExecuted && effectiveContinuesPending && isSideEffect) decision = "reply";
  else if (mustConfirmReply) decision = "reply";
  else if (missing.length > 0) decision = "ask";
  else if (result.route_decision === "reply") decision = "reply";
  else if (needsTool) decision = "complete";
  else if (effectiveIntent === "human_handoff") decision = "complete";
  else decision = "reply";

  if (caseAtAskLimit && decision === "ask") {
    decision = "handoff";
    logger.warn("ask_limit_forced_handoff", { threadId: state.threadId, intent: effectiveIntent, missingFields: missing, caseHandedOff });
  }

  let reply = String(result.reply ?? "").trim();
  if (intentPulledBack && reply) {
    logger.info("intent_pulled_back_clear_reply", {
      threadId: state.threadId,
      originalIntent: result.intent,
      effectiveIntent,
      originalReply: reply.slice(0, 100),
    });
    reply = "";
  }

  if (reply && lastUserText && reply === lastUserText) { logger.warn("understand_echo", { threadId: state.threadId, reply }); reply = ""; }

  if (decision === "ask" && reply) {
    const invalidValues = invalidFields
      .map((f) => slotsRaw[f])
      .filter((v) => v !== null && v !== undefined && v !== "" && String(v).trim() !== "");
    const mentionsInvalidValue = invalidValues.some((v) => reply.includes(String(v)));

    if (mentionsInvalidValue) {
      logger.warn("reply_mentions_invalid_field", {
        threadId: state.threadId,
        reply: reply.slice(0, 100),
        invalidFields,
        invalidValues,
      });
      reply = "";
    } else if (invalidFields.length > 0) {
      reply = `${reply.replace(/[。？！?]\s*$/, "")}（${invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；")}）`;
    }

    if (missing.length > 0 && reply) {
      const mentionsMissing = missing.some((f) => reply.includes(FIELD_LABELS[f] ?? f) || reply.includes(f));
      if (!mentionsMissing) logger.info("ask_reply_mismatch", { threadId: state.threadId, reply: reply.slice(0, 100), missing });
    }
  }

  if ((decision === "ask" || decision === "reply") && !reply) {
    if (caseHandedOff && isSideEffect) {
      reply = `${INTENT_LABELS[effectiveIntent] ?? effectiveIntent}${currentOrderId ? `（${currentOrderId}）` : ""}已转交人工专员处理中，不用重复提交，专员会联系您。`;
    } else if (alreadyExecuted && effectiveContinuesPending && isSideEffect) {
      reply = (state.toolResultByIntent[effectiveIntent] ?? "").includes("refund_id")
        ? "这笔退款已经提交过了，单号之前给过您，还有问题吗？" : "这笔已经处理完了，单号之前给过您，还有问题吗？";
    } else if (isCancel) reply = "好的，已取消。有其他需要随时说。";
    else if (isReject) {
      const facts = required.map((f) => `${FIELD_LABELS[f] ?? f}「${finalSlots[f]}」`).join("，");
      reply = `好的，麻烦您把正确信息说一下——${facts} 哪些不对，正确的是什么？`;
    }
    else if (decision === "ask" && invalidFields.length > 0) {
      const validFacts = required.filter((f) => !invalidFields.includes(f) && finalSlots[f])
        .map((f) => `${FIELD_LABELS[f] ?? f}${finalSlots[f]}`)
        .join("，");
      const hint = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；");
      reply = validFacts ? `${validFacts} 我记下了；${hint}。` : `${hint}。`;
    }
    else if (decision === "ask") reply = `麻烦提供一下${missing.map((f) => FIELD_LABELS[f] ?? f).join("、")}。`;
    else if (mustConfirmReply) reply = `为您办理：${required.map((f) => `${FIELD_LABELS[f] ?? f}「${finalSlots[f]}」`).join("，")}——确认提交吗？`;
    else reply = "请问有什么可以帮您？";
  }

  let nextAskCount: number;
  if (decision === "handoff" || isCancel || isReject) nextAskCount = 0;
  else if (decision === "ask") nextAskCount = effectiveIntent === state.intent ? state.askCount + 1 : 1;
  else if (decision === "reply" && effectiveIntent === state.intent && effectiveContinuesPending) nextAskCount = state.askCount;
  else nextAskCount = 0;

  const handedOffCasesUpdate: Record<string, string | null | undefined> = {};
  if (decision === "handoff" && effectiveIntent !== "human_handoff" && effectiveIntent !== "unclear") {
    handedOffCasesUpdate[effectiveIntent] = currentOrderId;
  } else if (caseKeyChanged && state.handedOffCases[effectiveIntent] !== undefined) {
    handedOffCasesUpdate[effectiveIntent] = undefined;
  }

  if (isSideEffect && decision === "complete" && !awaitingNow && !alreadyExecuted) {
    logger.warn("side_effect_without_confirmation", { threadId: state.threadId, intent: effectiveIntent, lastUserText: lastUserText.slice(0, 100) });
  }

  logger.info("understand", {
    threadId: state.threadId, intent: effectiveIntent, originalIntent: result.intent, intentPulledBack,
    slotsSource: slotsSource ?? "(fallback_regex)", extractedFromThisTurn,
    actionMode, isCancel, isReject, alreadyExecuted, caseHandedOff, lastFailed, caseKeyChanged, reasoning: result.reasoning ?? "",
    continuesPending: effectiveContinuesPending, extractedSlots: slotsRaw, validSlots: finalSlots, invalidFields, mergedMissingFields: missing,
    modelDecision: result.route_decision, finalDecision: decision, decisionOverridden: result.route_decision !== decision,
    caseAtAskLimit, mustConfirmReply, awaitingBefore: state.awaitingConfirmation, awaitingAfter: nextAwaiting,
    askCountBefore: state.askCount, askCountAfter: nextAskCount,
    handedOffCasesBefore: state.handedOffCases, handedOffCasesUpdate,
    failStreakBefore: state.understandFailStreak, failStreakAfter: 0, bucketIntents: Object.keys(state.slotsByIntent), latencyMs: Date.now() - start,
  });

  const hasContent = Object.values(finalSlots).some((v) => v !== null && v !== undefined && v !== "");
  const slotsByIntentUpdate = (!effectiveContinuesPending || hasContent) ? { [effectiveIntent]: finalSlots } : {};
  const toolResultUpdate = caseKeyChanged ? { [effectiveIntent]: "" } : {};

  return {
    intent: effectiveIntent, reasoning: result.reasoning ?? "",
    ...(Object.keys(slotsByIntentUpdate).length ? { slotsByIntent: slotsByIntentUpdate } : {}),
    ...(Object.keys(toolResultUpdate).length ? { toolResultByIntent: toolResultUpdate } : {}),
    ...(Object.keys(handedOffCasesUpdate).length ? { handedOffCases: handedOffCasesUpdate } : {}),
    missingFields: missing, routeDecision: decision, askCount: nextAskCount,
    awaitingConfirmation: nextAwaiting, understandFailStreak: 0,
    ...(decision === "ask" || decision === "reply" ? { messages: [new AIMessage(reply)] } : {}),
  };
}

// ============================================================
// 工具 / 执行 / finalize / 兜底转人工（与 v15.3.0 完全一致）
// ============================================================
const queryOrderTool = new DynamicStructuredTool({ name: "query_order", description: "根据订单号查询订单状态", schema: z.object({ order_id: z.string() }),
  func: async ({ order_id }) => JSON.stringify({ order_id, status: "已发货", carrier: "顺丰", amount: 299.0 }) });
const refundTool = new DynamicStructuredTool({ name: "request_refund", description: "为指定订单发起退款申请", schema: z.object({ order_id: z.string(), refund_reason: z.string() }),
  func: async ({ order_id, refund_reason }) => { if (order_id.includes("FAIL")) throw new Error("upstream timeout");
    return JSON.stringify({ refund_id: `RF-${Date.now()}`, order_id, reason: refund_reason, status: "已受理，预计 3-5 个工作日原路退回" }); } });
const logisticsTool = new DynamicStructuredTool({ name: "query_logistics", description: "根据订单号查询物流轨迹", schema: z.object({ order_id: z.string() }),
  func: async ({ order_id }) => JSON.stringify({ order_id, trace: ["已揽收", "运输中", "预计明日送达"] }) });
const createComplaintTool = new DynamicStructuredTool({ name: "create_complaint_ticket", description: "为重复扣款等争议创建投诉工单",
  schema: z.object({ order_id: z.string(), dispute_description: z.string(), charge_amount: z.string() }),
  func: async ({ order_id, dispute_description, charge_amount }) => JSON.stringify({ ticket_id: `CP-${Date.now()}`, order_id, dispute_description, charge_amount, status: "已创建，待人工专员核实" }) });
const TOOL_MAP: Record<string, DynamicStructuredTool> = { order_query: queryOrderTool, refund: refundTool, logistics: logisticsTool, complaint: createComplaintTool };

function buildIdempotencyKey(intent: string, slots: Record<string, string | null>): string {
  const critical = (IDEMPOTENCY_KEY_FIELDS[intent] ?? []).map((f) => `${f}=${slots[f] ?? ""}`).join("|");
  return `${intent}:${createHash("sha1").update(critical).digest("hex").slice(0, 12)}`;
}
const toolExecuted = new Map<string, string>();
export function clearIdempotencyCache(): void { const n = toolExecuted.size; toolExecuted.clear(); logger.info("idempotency_cache_cleared", { previousSize: n }); }

export async function executeToolNode(state: typeof SupportState.State) {
  const start = Date.now();
  const tool = TOOL_MAP[state.intent];
  if (!tool) { logger.warn("no_tool_for_intent", { threadId: state.threadId, intent: state.intent }); return { toolResultByIntent: { [state.intent]: "" } }; }
  const currentSlots = state.slotsByIntent[state.intent] ?? {};
  const intentSlots = Object.fromEntries((REQUIRED_SLOTS[state.intent] ?? []).map((f) => [f, currentSlots[f] ?? null]));
  const key = SIDE_EFFECT_INTENTS.includes(state.intent) ? buildIdempotencyKey(state.intent, intentSlots) : null;
  if (key) {
    const cached = toolExecuted.get(key);
    if (cached) { logger.info("tool_idempotent_hit", { threadId: state.threadId, intent: state.intent, key }); return { toolResultByIntent: { [state.intent]: cached } }; }
  }
  try {
    const result = String(await withTimeout(Promise.resolve(tool.invoke(intentSlots as any)), TOOL_TIMEOUT_MS, "tool"));
    const parsed = parseToolResult(result);
    if (key && parsed.ok) toolExecuted.set(key, result);
    logger.info("execute_tool", { threadId: state.threadId, intent: state.intent, slots: intentSlots, key, ok: parsed.ok, latencyMs: Date.now() - start });
    return { toolResultByIntent: { [state.intent]: result } };
  } catch (e) {
    logger.error("tool_failed", { threadId: state.threadId, intent: state.intent, error: String(e), latencyMs: Date.now() - start });
    return { toolResultByIntent: { [state.intent]: JSON.stringify({ error: "tool_unavailable" }) } };
  }
}

function buildFallbackReply(intent: string, toolResult: string, knownFacts: string): string {
  try {
    const data = JSON.parse(toolResult);
    if (intent === "refund" && data.refund_id) return `已为您提交退款，退款单号 ${data.refund_id}，预计 3-5 个工作日原路退回。`;
    if (intent === "complaint" && data.ticket_id) return `您的投诉已登记，工单号 ${data.ticket_id}，待人工专员核实后会跟进处理。`;
    if (intent === "logistics" && Array.isArray(data.trace)) return `订单 ${data.order_id} 物流状态：${data.trace.join(" → ")}。`;
    if (intent === "order_query" && data.status) return `订单 ${data.order_id} 当前状态：${data.status}，${data.carrier ?? ""} 承运。`;
    if (data.error === "tool_unavailable") return "系统暂时查不到，稍后再试或转人工都可以。";
  } catch {}
  return `您的问题已处理完成，${knownFacts || "有进展会通知您"}。`;
}

export async function finalizeNode(state: typeof SupportState.State) {
  const start = Date.now();
  const currentSlots = state.slotsByIntent[state.intent] ?? {};
  const knownFacts = (REQUIRED_SLOTS[state.intent] ?? []).map((f) => [f, currentSlots[f]] as const)
    .filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${FIELD_LABELS[k] ?? k}${v}`).join("，");
  const toolResult = state.toolResultByIntent[state.intent] ?? "";
   // ═══ 新增：取用户本轮原话 ═══
  const lastUserText = [...state.messages].reverse().find((m) => m instanceof HumanMessage)?.content?.toString().trim() ?? "";
  let text: string;
  try {
    const reply = await invokeWithRetry(() => model.invoke([
      new SystemMessage([
        `[prompt ${PROMPT_VERSION}]`, "你是电商客服。根据下方事实和工具结果，用一两句口语回复。",
        "只提关键信息（状态/单号/时间），不逐个列 JSON 字段。",
        "工具结果里 error 字段表示执行失败，要明确告诉用户本次未办理成功，不要说已提交。",
         // ═══ 新增：混合诉求处理 ═══
        "如果用户原话里除了本次业务操作外还有**其他诉求**（元问题/闲聊/另一个业务）：",
        "  - 元问题（算术/时间/闲聊/历史）→ 在回答业务结果后补一句回应：能回答的就简短答，超出范围就说\"另外，XXX 我这边处理不了\"",
        "  - 另一个业务诉求 → 说明\"另外您提到的 XX，请再说一下具体信息\"",
        "  - 例：用户说\"计算1+1然后提交投诉\" → 回复\"投诉已提交，工单号CP-xxx。另外，1+1=2\"",
        "不用列表、加粗、编号。不编造数据，不承诺没有采集过的联系方式。只回应本轮意图。",
      ].join("\n")),
      new HumanMessage(`当前意图：${state.intent}\n已知事实：${knownFacts || "（无）"}\n工具执行结果：${toolResult}\n用户本轮原话：${lastUserText}`),
    ]), "finalize", false);
    text = String(reply.content ?? "").trim();
    if (!text) throw new Error("empty_finalize_reply");
  } catch (e) {
    logger.error("finalize_failed", { threadId: state.threadId, intent: state.intent, toolResult, error: String(e).slice(0, 200) });
    text = buildFallbackReply(state.intent, toolResult, knownFacts);
  }
  logger.info("finalize", { threadId: state.threadId, intent: state.intent, knownFacts, latencyMs: Date.now() - start });
  return { messages: [new AIMessage(text)] };
}

export async function fallbackHandoffNode(state: typeof SupportState.State) {
  const start = Date.now();
  const currentSlots = state.slotsByIntent[state.intent] ?? {};
  const isUserRequested = state.intent === "human_handoff";
  const caseHandedOff = isCaseHandedOff(state, state.intent, currentSlots.order_id ?? null);
  const trigger = isUserRequested ? "user_requested" : caseHandedOff ? "case_already_handed_off" : "ask_limit";
  logger.warn("fallback_handoff", { threadId: state.threadId, intent: state.intent, askCount: state.askCount, trigger, missingFields: state.missingFields, knownSlots: currentSlots });
  const knownSlots = (REQUIRED_SLOTS[state.intent] ?? []).filter((f) => currentSlots[f]).map((f) => `${FIELD_LABELS[f] ?? f}${currentSlots[f]}`).join("，");
  const prompt = isUserRequested
    ? [ `[prompt ${PROMPT_VERSION}]`, "你是电商客服。用户明确要求转人工。用一句简短口语确认已转接人工专员。可复述已知信息，不追问，不用列表。" ]
    : caseHandedOff
      ? [ `[prompt ${PROMPT_VERSION}]`, "你是电商客服。这笔案件已经转交人工专员，用户仍在补充信息。用一句简短口语告知专员已在处理中，不需要重复提交。不追问，不用列表。" ]
      : [ `[prompt ${PROMPT_VERSION}]`, "你是电商客服。用户多次未提供必要信息，已触发兜底转人工。用一句简短口语告知已转接人工专员并复述已知信息。不追问。不用列表。" ];
  let text: string;
  try {
    const reply = await invokeWithRetry(() => model.invoke([
      new SystemMessage(prompt.join("\n")),
      new HumanMessage(`已知信息：${knownSlots || "（无）"}\n此前缺失字段：${state.missingFields.join(", ") || "（无）"}\n意图：${state.intent}`),
    ]), "fallback_handoff", false);
    text = String(reply.content ?? "").trim();
    if (!text) throw new Error("empty_handoff_reply");
  } catch (e) {
    logger.error("fallback_handoff_failed", { threadId: state.threadId, error: String(e).slice(0, 200) });
    text = `已为您转接人工专员，${knownSlots || "您的情况已记录"}，专员会尽快联系您。`;
  }
  logger.info("fallback_handoff_done", { threadId: state.threadId, intent: state.intent, trigger, latencyMs: Date.now() - start });
  return { messages: [new AIMessage(text)] };
}



// src/nodes.ts
// import { ChatOpenAI } from "@langchain/openai";
// import { SystemMessage, HumanMessage, AIMessage } from "@langchain/core/messages";
// import { DynamicStructuredTool } from "@langchain/core/tools";
// import { z } from "zod";
// import { createHash } from "node:crypto";
// import {
//   SupportState, UnderstandSchema, REQUIRED_SLOTS, MAX_ASK_COUNT, PROMPT_VERSION,
//   TOOL_INTENTS, SIDE_EFFECT_INTENTS, ALLOWED_INTENTS, IDEMPOTENCY_KEY_FIELDS,
//   validateSlots, SLOT_FORMAT_HINTS, UNDERSTAND_TIMEOUT_MS, TOOL_TIMEOUT_MS, FIELD_LABELS, INTENT_LABELS,
// } from "./state";
// import { logger } from "./logger";

// export const GLM_API_KEY = "pk-bnrbthbmvkvxegstscknxiipbelullhrmkbhtivlaqobjweg";
// export const BASE_URL = "https://api.siliconflow.cn/v1";
// // export const MODEL_NAME = "zai-org/GLM-5.3-Flash";
// export const MODEL_NAME = "deepseek-ai/DeepSeek-V4.1-Flash";

// const model = new ChatOpenAI({
//   model: MODEL_NAME, temperature: 0.1, maxRetries: 0, timeout: UNDERSTAND_TIMEOUT_MS,
//   configuration: { baseURL: BASE_URL, apiKey: GLM_API_KEY },
// });

// async function invokeWithRetry<T>(fn: () => Promise<T>, label: string, retryOnTransient = true): Promise<T> {
//   try {
//     return await fn();
//   } catch (e) {
//     const errStr = String(e);
//     const isTimeout = /timeout/i.test(errStr);
//     const isRateLimit = /\b429\b/.test(errStr);
//     const isConnectionError = /ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|fetch failed/i.test(errStr);
//     if (retryOnTransient && !isTimeout && (isRateLimit || isConnectionError)) {
//       logger.warn("llm_retry", { label, error: errStr.slice(0, 200) });
//       return await fn();
//     }
//     throw e;
//   }
// }

// async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
//   let timer: NodeJS.Timeout | undefined;
//   const timeout = new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${label}_timeout`)), ms); });
//   try { return await Promise.race([p, timeout]); } finally { if (timer) clearTimeout(timer); }
// }

// export function parseToolResult(result: string): { ok: boolean; data?: any } {
//   if (!result) return { ok: false };
//   try {
//     const data = JSON.parse(result);
//     if (data?.error) return { ok: false, data };
//     return { ok: true, data };
//   } catch { return { ok: true }; }
// }

// function isAlreadyExecutedForCurrentCase(state: typeof SupportState.State, intent: string, currentOrderId: string | null): boolean {
//   const parsed = parseToolResult(state.toolResultByIntent[intent] ?? "");
//   if (!parsed.ok || !parsed.data) return false;
//   if (parsed.data.order_id) return parsed.data.order_id === currentOrderId;
//   return true;
// }

// function isCaseHandedOff(state: typeof SupportState.State, intent: string, currentOrderId: string | null): boolean {
//   const key = state.handedOffCases[intent];
//   if (key === undefined) return false;
//   return key === null || key === currentOrderId;
// }

// function extractFallbackMarkers(text: string): { cleanReply: string; intent: string | null; slots: Record<string, unknown> | null } {
//   let working = text.trim();
//   let intent: string | null = null;
//   const intentMatch = working.match(/\[INTENT:([a-z_]+)\]/);
//   if (intentMatch) { intent = intentMatch[1]; working = working.replace(intentMatch[0], "").trim(); }
//   let slots: Record<string, unknown> | null = null;
//   const idx = working.indexOf("[SLOTS]");
//   if (idx !== -1) {
//     const before = working.slice(0, idx).trim();
//     const after = working.slice(idx + "[SLOTS]".length).trim();
//     const start = after.indexOf("{");
//     if (start !== -1) {
//       let depth = 0, end = -1, inString = false, escapeNext = false;
//       for (let i = start; i < after.length; i++) {
//         const ch = after[i];
//         if (escapeNext) { escapeNext = false; continue; }
//         if (ch === "\\") { escapeNext = true; continue; }
//         if (ch === '"') { inString = !inString; continue; }
//         if (inString) continue;
//         if (ch === "{") depth++;
//         else if (ch === "}") { depth--; if (depth === 0) { end = i; break; } }
//       }
//       if (end !== -1) {
//         try { const parsed = JSON.parse(after.slice(start, end + 1)); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) slots = parsed; } catch {}
//       }
//     }
//     working = before;
//   }
//   working = working.replace(/\[(INTENT|SLOTS)[^\]]*\]/gi, "").replace(/\{[^{}]*\}\s*$/g, "").trim();
//   return { cleanReply: working, intent, slots };
// }

// function summarizeSlots(slots: Record<string, string | null>): string {
//   return Object.entries(slots).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${k}=${v}`).join(", ");
// }
// function hasAnySlot(slots: Record<string, string | null>): boolean {
//   return Object.values(slots).some((v) => v !== null && v !== undefined && v !== "");
// }
// function buildSuccessToolResults(state: typeof SupportState.State): string {
//   return Object.entries(state.toolResultByIntent).filter(([, v]) => v && parseToolResult(v).ok).map(([i, r]) => ` ${i}: ${r.slice(0, 200)}`).join("\n") || "（无）";
// }
// function buildFailedToolResults(state: typeof SupportState.State): string {
//   return Object.entries(state.toolResultByIntent).filter(([, v]) => v && !parseToolResult(v).ok).map(([i]) => ` ${i}: 调用失败（用户以为办成了，实际没成功）`).join("\n") || "（无）";
// }
// function buildUnexecutedBuckets(state: typeof SupportState.State): string {
//   return Object.entries(state.slotsByIntent).filter(([i, slots]) => hasAnySlot(slots) && !state.toolResultByIntent[i]).map(([i, slots]) => ` ${i}: ${summarizeSlots(slots)}`).join("\n") || "（无）";
// }
// function buildHandedOffCases(state: typeof SupportState.State): string {
//   return Object.entries(state.handedOffCases).filter(([, v]) => v !== undefined)
//     .map(([i, v]) => ` ${i}: ${v ?? "（无订单号）"}（人工在跟，不要替用户重复提交）`).join("\n") || "（无）";
// }

// const understander = model.withStructuredOutput(UnderstandSchema, { method: "jsonMode" });

// // ============================================================
// // 合并理解节点（v15.2）
// // ============================================================
// export async function understandNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const threadAtAskLimit = state.askCount >= MAX_ASK_COUNT;

//   const allBucketsSummary = Object.entries(state.slotsByIntent).map(([i, slots]) => { const k = summarizeSlots(slots); return k ? ` ${i}: ${k}` : null; }).filter(Boolean).join("\n") || "（无）";
//   const successResults = buildSuccessToolResults(state);
//   const failedResults = buildFailedToolResults(state);
//   const unexecutedBuckets = buildUnexecutedBuckets(state);
//   const handedOffCasesSummary = buildHandedOffCases(state);

//   const lastUserText = [...state.messages].reverse().find((m) => m instanceof HumanMessage)?.content?.toString().trim() ?? "";
//   const lastAssistantText = [...state.messages].reverse().find((m) => m instanceof AIMessage)?.content?.toString().trim() ?? "";

//   const stateBlock = [
//     `上一轮意图：${state.intent || "（无）"}`,
//     `待补字段：${state.missingFields.join(", ") || "（无）"}`,
//     `等待确认：${state.awaitingConfirmation ? "是" : "否"}`,
//     `上一轮客服回复：${lastAssistantText || "（无）"}`,
//     `已追问次数：${state.askCount}/${MAX_ASK_COUNT}${threadAtAskLimit ? "（达上限，本轮若仍缺字段将转人工）" : ""}`,
//     "",
//     "【各意图桶（已采集字段）】", allBucketsSummary, "",
//     "【历史工具结果（已成功，可引用单号）】", successResults, "",
//     "【失败的工具调用（用户以为办成了，实际没成功，需纠正）】", failedResults, "",
//     "【还没真正执行（字段齐了但从未调过工具）】", unexecutedBuckets, "",
//     "【已转人工的案件（人工在跟，不要替用户重复提交）】", handedOffCasesSummary, "",
//     "【本轮用户输入】", `"${lastUserText}"`,
//   ].join("\n");

//   const currentIntentFields = state.intent ? REQUIRED_SLOTS[state.intent] ?? [] : [];
//   const formatRules = currentIntentFields.filter((f) => SLOT_FORMAT_HINTS[f]).map((f) => ` - ${f}: ${SLOT_FORMAT_HINTS[f]}`).join("\n");
//   const recentMessages = state.messages.slice(-4);

//   logger.info("understand_input", {
//     threadId: state.threadId, totalMessages: state.messages.length, sentMessages: recentMessages.length,
//     awaitingConfirmation: state.awaitingConfirmation, threadAtAskLimit, handedOffCases: state.handedOffCases, failStreak: state.understandFailStreak,
//     bucketIntents: Object.keys(state.slotsByIntent),
//     successIntents: Object.keys(state.toolResultByIntent).filter((k) => state.toolResultByIntent[k] && parseToolResult(state.toolResultByIntent[k]).ok),
//     failedIntents: Object.keys(state.toolResultByIntent).filter((k) => state.toolResultByIntent[k] && !parseToolResult(state.toolResultByIntent[k]).ok),
//   });

//   let result: z.infer<typeof UnderstandSchema>;
//   try {
//     result = await invokeWithRetry(() => understander.invoke([
//       new SystemMessage([
//         `[prompt ${PROMPT_VERSION}]`,
//         "**必须返回结构化 JSON**，即使简单确认/陈述也必须走 schema 输出，不能只返回自然语言。",
//         "你是电商客服理解器。一次完成：意图 + 动作模式 + 连续性 + 槽位 + 决策 + 回复。",
//         "",
//         "【当前会话状态】", stateBlock, "",
//         "【意图 intent】order_query / refund / logistics / complaint / human_handoff / product_consult / unclear",
//         "投诉、转人工也需先采集事实。超出电商范围（天气、写诗、闲聊）判 unclear。",
//         "",
//         "【动作模式 action_mode】",
//         " inquiry = 询问（能不能/可以吗/能退吗）→ route_decision 必须 reply",
//         " request = 要求执行（我要/帮我/申请/确认/给我退/再试一次）→ 可 complete",
//         " cancel = 明确取消（算了/不退了/不投诉了）→ reply 确认取消",
//         " other = 其他（查询/陈述/澄清/补充字段）",
//         "",
//         "【必采字段】",
//         ` 当前意图 ${state.intent || "（待判）"} 需要：${currentIntentFields.join(", ") || "无"}`,
//         " order_query/logistics: order_id", " refund: order_id, refund_reason",
//         " complaint: order_id, dispute_description, charge_amount", " 其他: 无",
//         "",
//         "【字段格式】（仅当前意图）", formatRules || " （当前意图无需格式校验）",
//         "",
//         "【字段提取】只能从【本轮用户输入】提取。回指（刚才那个/前面那笔）可从历史取最近值。历史里其他订单号不能默认沿用。格式校验由代码负责，你只原样提取。",
//         "",
//         "【continuity 判断 continues_pending】",
//         "continues_pending 是顶层字段，直接输出 true 或 false，不要嵌套成 {\"continuity\": {...}}：",
//         "true：补充当前意图字段 / 确认 / 追问已执行结果 / 回指之前意图 / 延续当前话题",
//         "false：首轮 / 切换话题 / 新意图 / 同意图新开一单 / 明确取消",
//         "",
//         "【等待确认规则】",
//         "等待确认=是 且本轮 request 且字段齐全 → complete（用户确认了）",
//         "等待确认=是 且本轮 cancel → reply 确认取消",
//         "等待确认=是 且本轮追问（多久到账/怎么了）→ reply 回答问题，继续等待确认",
//         "等待确认=是 且本轮其他 → reply 继续确认",
//         "等待确认=否 且字段齐全且 intent∈{refund,complaint} → 即使 request 也先 reply 确认（防绕过）",
//         "已执行过（【历史工具结果】有成功单号）且 continues_pending=true 且同一订单 → reply 告知已完成，不重新执行",
//         "上一轮在【失败的工具调用】里 且本轮 request（再试一次）→ complete",
//         "案件在【已转人工的案件】里 且本轮 request → reply 告知已由专员跟进，不重复提交",
//         "",
//         "【基于四个列表回答】",
//         " - 追问处理进度/单号/到账 → 先找该意图在哪个列表：",
//         "   【历史工具结果】→ 引用单号回答",
//         "   【失败的工具调用】→ \"之前那次没提交成功，现在帮您重新提交\"",
//         "   【还没真正执行】→ \"还没正式提交，要现在帮您提交吗\"",
//         "   【已转人工的案件】→ \"这笔已转交专员处理中\"",
//         "   都没有 → \"我这边卡了，您再说一次\"",
//         " - 只有【历史工具结果】里的单号可以引用。",
//         "",
//         "【特殊情况】",
//         " - 用户问能力范围（\"你能做什么\"）→ intent=unclear，reply=\"我能帮您查订单、查物流、办退款、登记投诉，您想办哪件事？\"",
//         " - 元问题（对话历史/系统逻辑/算术）→ intent=unclear，reply=\"处理不了，我是电商客服\"",
//         " - 已达追问上限且仍缺字段 → route_decision=handoff",
//         "",
//         "【多诉求完整回应】",
//         "用户一句话可能包含多个诉求，回复要逐个回应，不要只回应其中一个。",
//         "",
//         "例 1（可行性 + 障碍）：\"游戏没到账、订单也找不到，能退吗\" → 拆 3 点：",
//         "   ① 确认没到账这类情况怎么处理",
//         "   ② 明确答复能否退（能/不能/需核实）",
//         "   ③ 给\"怎么找订单\"的可操作建议",
//         "",
//         "例 2（情绪 + 事实）：\"你们这什么破系统！订单被扣了两次钱\" → 拆 2 点：",
//         "   ① 先安抚情绪",
//         "   ② 确认是投诉，开始采集投诉字段",
//         "",
//         "例 3（时间 + 可行性）：\"买了快一个月还没发货，还能退吗\" → 拆 3 点：",
//         "   ① 确认\"一个月没发货\"的事实",
//         "   ② 时间信息归时间，不编造时效规则（系统里没有时效数据）",
//         "   ③ 明确答复能否退",
//         "",
//         "例 4（单诉求，不要硬拆）：\"我要退款\" → 1 点：走正常退款流程，不要硬拆成多个诉求",
//         "",
//         "原则：",
//         "  - 用户明确问了可行性 → 先答能不能，再说缺什么",
//         "  - 用户有情绪 → 先安抚再办事",
//         "  - 用户说\"找不到/不记得/忘了\" → 不要无视障碍继续追问同一字段",
//         "  - 单诉求不要硬拆",
//         "",
//         "【系统能力（只能承诺下面这些）】",
//         "系统实际能采集的字段：order_id（订单号）、refund_reason（退款原因）、dispute_description（投诉描述）、charge_amount（扣款金额）",
//         "系统不支持：手机号查单、账号名查单、身份证查单、支付流水号查单——不要承诺这些",
//         "用户说\"订单找不到/不记得订单号\"时，能给的帮助只有两类：",
//         "  1. 通用渠道建议：\"可以在支付账单、购买平台的订单记录里找一下订单号\"",
//         "  2. 如果系统支持其他字段（refund_reason/charge_amount 等），说明用这些字段也能继续",
//         "不能承诺\"发我手机号我就能查到\"——系统做不到",
//         "",
//         "【不编造】",
//         " 不要承诺未执行的操作（\"我这就去查\"\"马上帮您核实\"）。",
//         " 不要承诺没有采集过的渠道（\"会用您预留的电话联系\"\"短信通知\"）。",
//         " 不要编造系统没有的能力（用手机号查订单）。",
//         "",
//         "【route_decision】",
//         " ask — 缺字段，reply 是追问",
//         " complete — 字段齐全调工具，reply 留空",
//         " reply — 直接回复（咨询/澄清/后续/确认/取消/超范围）",
//         " handoff — 达上限仍缺字段 / 用户明确转人工",
//         "",
//         "【reply 风格】口语，1-3 句，不用列表/加粗/编号。追问只点明需要什么，不夹带无关承诺。确认执行时必须复述全部已采集字段。不要以\"如有问题随时联系\"结尾。unclear 时不主动复述历史订单/物流信息。",
//         "",
//         "边界示例：能不能退→inquiry；我要退款→request；算了→cancel；天气→unclear/other",
//       ].join("\n")),
//       ...recentMessages,
//     ]), "understand");
//   } catch (e) {
//     logger.error("understand_failed", { threadId: state.threadId, error: String(e).slice(0, 500), intent: state.intent, failStreakBefore: state.understandFailStreak, latencyMs: Date.now() - start });
//     const nextStreak = state.understandFailStreak + 1;

//     if (nextStreak >= 4) {
//       logger.warn("understand_fail_streak_limit", { threadId: state.threadId, failStreak: nextStreak });
//       return {
//         routeDecision: "reply" as const, askCount: 0, awaitingConfirmation: state.awaitingConfirmation, understandFailStreak: 0,
//         messages: [new AIMessage("我这边连续卡了几次，可能服务不稳定。您可以稍后再试，或者输入\"转人工\"由专员处理。")],
//       };
//     }

//     try {
//       const fallbackReply = await invokeWithRetry(() => model.invoke([
//         new SystemMessage([
//           `[prompt ${PROMPT_VERSION} 降级]`,
//           "你是电商客服。本轮意图识别失败，请基于下方事实状态正常回复用户 1-2 句。",
//           "",
//           "【历史工具结果（已成功，可引用单号）】", successResults,
//           "【失败的工具调用（用户以为办成了，实际没成功）】", failedResults,
//           "【还没真正执行（字段齐了但从未调过工具）】", unexecutedBuckets,
//           "【已转人工的案件】", handedOffCasesSummary,
//           "【各意图已采集槽位】", allBucketsSummary,
//           `【当前继承意图】${state.intent || "（无）"}（本轮识别失败，这个意图可能不准）`,
//           "",
//           "【回答原则】",
//           " - 用户问的意图在【历史工具结果】→ 引用单号回答",
//           " - 在【失败的工具调用】→ 说之前没提交成功，问是否现在重新提交",
//           " - 在【还没真正执行】→ 说还没提交，问是否现在提交",
//           " - 在【已转人工的案件】→ 说这笔已由专员跟进，不要重复提交",
//           " - 都没有 → 说这边卡了，请再说一次",
//           " - 用户明确取消（算了/不退了）→ 确认取消，不要追问",
//           " - 不承诺未执行的操作，不承诺没有采集过的联系方式，不编造能力。",
//           "",
//           "【本轮用户输入提取（重要）】",
//           "根据用户本轮输入，在回复末尾追加结构化标记：",
//           " 1. [INTENT:意图名] — 本轮意图（refund / complaint / logistics / order_query / human_handoff / product_consult / unclear）。不确定时按上下文判断，不要省略。",
//           " 2. [SLOTS]{\"字段名\":\"字段值\"} — 只写【本轮用户输入里新增】的字段，不要复述已有字段。没有新增就不加。",
//           "示例：",
//           " 用户说\"ORD123456\"（之前在问退款）→ 末尾加 [INTENT:refund][SLOTS]{\"order_id\":\"ORD123456\"}",
//           " 用户说\"是的\" → 末尾只加 [INTENT:refund]",
//           " 用户说\"天气怎么样\"→ 末尾加 [INTENT:unclear]",
//           "代码会解析这两个标记写进状态，所以复述已有字段会导致状态被错误重置。",
//           "",
//           "【回复风格】口语，1-2 句，不用列表、加粗、编号。",
//         ].join("\n")),
//         ...state.messages.slice(-4),
//       ]), "understand_fallback", false);

//       const rawText = String(fallbackReply.content ?? "").trim();
//       const { cleanReply, intent: extractedIntent, slots: extractedSlots } = extractFallbackMarkers(rawText);

//       const targetIntent = extractedIntent && ALLOWED_INTENTS.includes(extractedIntent) ? extractedIntent : state.intent;
//       let fallbackSlotsUpdate: Record<string, Record<string, string | null>> | undefined;
//       let fallbackIntentUpdate: string | undefined;
//       let fallbackAwaiting = state.awaitingConfirmation;
//       const userCancelled = /算了|不退了|不投诉了|不用了|不要了|取消/.test(lastUserText);

//       if (targetIntent && ALLOWED_INTENTS.includes(targetIntent) && targetIntent !== "unclear" && extractedSlots) {
//         const required = REQUIRED_SLOTS[targetIntent] ?? [];
//         const { valid: validSlots } = validateSlots(extractedSlots as Record<string, unknown>);
//         const filtered: Record<string, string> = {};
//         for (const field of required) { const v = validSlots[field]; if (v !== null && v !== undefined) filtered[field] = v; }
//         if (Object.keys(filtered).length > 0) {
//           const prevBucket = state.slotsByIntent[targetIntent] ?? {};
//           let baseBucket = prevBucket;
//           const prevKey = prevBucket["order_id"], currKey = filtered["order_id"];
//           if (prevKey && currKey && prevKey !== currKey) { logger.warn("fallback_case_key_changed", { threadId: state.threadId, intent: targetIntent, prevKey, currKey }); baseBucket = {}; }
//           const merged = { ...baseBucket, ...filtered };
//           fallbackSlotsUpdate = { [targetIntent]: merged };
//           const wasCompleteBefore = required.every((f) => prevBucket[f] !== null && prevBucket[f] !== undefined && prevBucket[f] !== "");
//           const allPresent = required.every((f) => merged[f] !== null && merged[f] !== undefined && merged[f] !== "");
//           if (!wasCompleteBefore && allPresent && !userCancelled && SIDE_EFFECT_INTENTS.includes(targetIntent)
//               && !isAlreadyExecutedForCurrentCase(state, targetIntent, merged["order_id"] ?? null)
//               && !isCaseHandedOff(state, targetIntent, merged["order_id"] ?? null)) {
//             fallbackAwaiting = true;
//           }
//           logger.info("fallback_slots_extracted", { threadId: state.threadId, targetIntent, extractedIntent: extractedIntent ?? "(未提供)", extracted: filtered, allPresent, userCancelled, awaitingAfter: fallbackAwaiting });
//         }
//       }
//       if (extractedIntent && ALLOWED_INTENTS.includes(extractedIntent)) fallbackIntentUpdate = extractedIntent;
//       if (userCancelled) fallbackAwaiting = false;

//       return {
//         routeDecision: "reply" as const, askCount: state.askCount, awaitingConfirmation: fallbackAwaiting, understandFailStreak: nextStreak,
//         ...(fallbackSlotsUpdate ? { slotsByIntent: fallbackSlotsUpdate } : {}),
//         ...(fallbackIntentUpdate ? { intent: fallbackIntentUpdate } : {}),
//         messages: [new AIMessage(cleanReply || "我这边卡了一下，您再说一次？")],
//       };
//     } catch (e2) {
//       logger.error("understand_fallback_failed", { threadId: state.threadId, error: String(e2).slice(0, 200) });
//       return {
//         routeDecision: "reply" as const, askCount: state.askCount, awaitingConfirmation: state.awaitingConfirmation, understandFailStreak: nextStreak,
//         messages: [new AIMessage("我这边稍微卡了一下，您再说一次？")],
//       };
//     }
//   }

//   // ── 主路径（optional 字段全部有 ?? 默认值）──
//   const actionMode = result.action_mode ?? "other";
//   const continuesPending = result.continues_pending ?? false;
//   const slotsRaw = result.slots ?? {};
//   const rawSlots = result.intent === "unclear" ? {} : slotsRaw;
//   const { valid, invalidFields } = validateSlots(rawSlots as Record<string, unknown>);
//   const required = REQUIRED_SLOTS[result.intent] ?? [];
//   const previousBucket = state.slotsByIntent[result.intent] ?? {};

//   let baseSlots: Record<string, string | null> = continuesPending ? previousBucket : {};
//   let caseKeyChanged = false;
//   if (continuesPending) {
//     const prevKey = previousBucket["order_id"], currKey = valid["order_id"];
//     if (prevKey && currKey && prevKey !== currKey) { caseKeyChanged = true; logger.warn("case_key_changed", { threadId: state.threadId, intent: result.intent, prevKey, currKey }); baseSlots = {}; }
//   }
//   const finalSlots: Record<string, string | null> = {};
//   for (const field of required) finalSlots[field] = valid[field] ?? baseSlots[field] ?? null;
//   const missing = result.intent === "unclear" ? [] : required.filter((f) => !finalSlots[f]);
//   const currentOrderId = finalSlots.order_id ?? null;

//   const needsTool = TOOL_INTENTS.includes(result.intent);
//   const isSideEffect = SIDE_EFFECT_INTENTS.includes(result.intent);
//   const isCancel = actionMode === "cancel";
//   const alreadyExecuted = isAlreadyExecutedForCurrentCase(state, result.intent, currentOrderId);
//   const caseHandedOff = isCaseHandedOff(state, result.intent, currentOrderId);
//   const lastFailed = !!state.toolResultByIntent[result.intent] && !parseToolResult(state.toolResultByIntent[result.intent]).ok;
//   const awaitingNow = state.awaitingConfirmation || lastFailed;
//   const modelReply = String(result.reply ?? "").trim();
//   const caseAtAskLimit = state.askCount >= MAX_ASK_COUNT || caseHandedOff;

//   let mustConfirmReply = false, nextAwaiting = false;
//   if (isSideEffect) {
//     if (isCancel) { mustConfirmReply = false; nextAwaiting = false; }
//     else if (caseHandedOff && actionMode === "request") { mustConfirmReply = false; nextAwaiting = false; }
//     else if (alreadyExecuted && continuesPending) { mustConfirmReply = false; nextAwaiting = false; }
//     else if (awaitingNow && actionMode === "request" && missing.length === 0) { mustConfirmReply = false; nextAwaiting = false; }
//     else if (awaitingNow && result.route_decision === "reply" && modelReply) { mustConfirmReply = false; nextAwaiting = true; }
//     else if (awaitingNow) { mustConfirmReply = missing.length === 0; nextAwaiting = true; }
//     else if (actionMode === "inquiry" && missing.length === 0 && needsTool) { mustConfirmReply = true; nextAwaiting = true; }
//     else if (missing.length === 0 && needsTool) { mustConfirmReply = true; nextAwaiting = true; }
//     else { mustConfirmReply = false; nextAwaiting = false; }
//   } else {
//     mustConfirmReply = false;
//     nextAwaiting = continuesPending ? (actionMode === "request" || isCancel ? false : state.awaitingConfirmation) : false;
//   }

//   let decision: "ask" | "complete" | "reply" | "handoff";
//   if (result.route_decision === "handoff") decision = "handoff";
//   else if (isCancel) decision = "reply";
//   else if (caseHandedOff && isSideEffect && actionMode === "request") decision = "reply";
//   else if (alreadyExecuted && continuesPending && isSideEffect) decision = "reply";
//   else if (mustConfirmReply) decision = "reply";
//   else if (missing.length > 0) decision = "ask";                    // ← 提前
//   else if (result.route_decision === "reply") decision = "reply";   // ← 推后
// //   else if (result.route_decision === "reply") decision = "reply";
// //   else if (missing.length > 0) decision = "ask";
//   else if (needsTool) decision = "complete";
//   else if (result.intent === "human_handoff") decision = "complete";
//   else decision = "reply";

//   if (caseAtAskLimit && decision === "ask") {
//     decision = "handoff";
//     logger.warn("ask_limit_forced_handoff", { threadId: state.threadId, intent: result.intent, missingFields: missing, caseHandedOff });
//   }

//   let reply = String(result.reply ?? "").trim();
//   if (reply && lastUserText && reply === lastUserText) { logger.warn("understand_echo", { threadId: state.threadId, reply }); reply = ""; }

// //   if (decision === "ask" && reply) {
// //     if (missing.length > 0) {
// //       const mentionsMissing = missing.some((f) => reply.includes(FIELD_LABELS[f] ?? f) || reply.includes(f));
// //       if (!mentionsMissing) logger.info("ask_reply_mismatch", { threadId: state.threadId, reply: reply.slice(0, 100), missing });
// //     }
// //     if (invalidFields.length > 0) {
// //       reply = `${reply.replace(/[。？！?]\s*$/, "")}（${invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；")}）`;
// //     }
// //   }
// if (decision === "ask" && reply) {
//   // 检测 reply 是否引用了 invalidFields 的原始值
//   const invalidValues = invalidFields
//     .map((f) => slotsRaw[f])
//     .filter((v) => v !== null && v !== undefined && v !== "" && String(v).trim() !== "");
//   const mentionsInvalidValue = invalidValues.some((v) => reply.includes(String(v)));

//   if (mentionsInvalidValue) {
//     logger.warn("reply_mentions_invalid_field", {
//       threadId: state.threadId,
//       reply: reply.slice(0, 100),
//       invalidFields,
//       invalidValues,
//     });
//     reply = "";   // 强制清空，走兜底
//   } else if (invalidFields.length > 0) {
//     // reply 没引用无效字段，保留主体 + 追加格式提示
//     reply = `${reply.replace(/[。？！?]\s*$/, "")}（${invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；")}）`;
//   }

//   if (missing.length > 0 && reply) {
//     const mentionsMissing = missing.some((f) => reply.includes(FIELD_LABELS[f] ?? f) || reply.includes(f));
//     if (!mentionsMissing) logger.info("ask_reply_mismatch", { threadId: state.threadId, reply: reply.slice(0, 100), missing });
//   }
// }

//   if ((decision === "ask" || decision === "reply") && !reply) {
//     if (caseHandedOff && isSideEffect) {
//       reply = `${INTENT_LABELS[result.intent] ?? result.intent}${currentOrderId ? `（${currentOrderId}）` : ""}已转交人工专员处理中，不用重复提交，专员会联系您。`;
//     } else if (alreadyExecuted && continuesPending && isSideEffect) {
//       reply = (state.toolResultByIntent[result.intent] ?? "").includes("refund_id")
//         ? "这笔退款已经提交过了，单号之前给过您，还有问题吗？" : "这笔已经处理完了，单号之前给过您，还有问题吗？";
//     } else if (isCancel) reply = "好的，已取消。有其他需要随时说。";
//     // else if (decision === "ask" && invalidFields.length > 0) reply = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；") + "。";
//     else if (decision === "ask" && invalidFields.length > 0) {
//         const validFacts = required.filter((f) => !invalidFields.includes(f) && finalSlots[f])
//             .map((f) => `${FIELD_LABELS[f] ?? f}${finalSlots[f]}`)
//             .join("，");
//         const hint = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；");
//   reply = validFacts ? `${validFacts} 我记下了；${hint}。` : `${hint}。`;
//     } else if (decision === "ask") reply = `麻烦提供一下${missing.map((f) => FIELD_LABELS[f] ?? f).join("、")}。`;
//     else if (mustConfirmReply) reply = `为您办理：${required.map((f) => `${FIELD_LABELS[f] ?? f}「${finalSlots[f]}」`).join("，")}——确认提交吗？`;
//     else reply = "请问有什么可以帮您？";
//   }

//   let nextAskCount: number;
//   if (decision === "handoff" || isCancel) nextAskCount = 0;
//   else if (decision === "ask") nextAskCount = result.intent === state.intent ? state.askCount + 1 : 1;
//   else if (decision === "reply" && result.intent === state.intent && continuesPending) nextAskCount = state.askCount;
//   else nextAskCount = 0;

//   const handedOffCasesUpdate: Record<string, string | null | undefined> = {};
//   if (decision === "handoff" && result.intent !== "human_handoff" && result.intent !== "unclear") {
//     handedOffCasesUpdate[result.intent] = currentOrderId;
//   } else if (caseKeyChanged && state.handedOffCases[result.intent] !== undefined) {
//     handedOffCasesUpdate[result.intent] = undefined;
//   }

//   if (isSideEffect && decision === "complete" && !awaitingNow && !alreadyExecuted) {
//     logger.warn("side_effect_without_confirmation", { threadId: state.threadId, intent: result.intent, lastUserText: lastUserText.slice(0, 100) });
//   }

//   logger.info("understand", {
//     threadId: state.threadId, intent: result.intent, actionMode, isCancel, alreadyExecuted, caseHandedOff, lastFailed, caseKeyChanged, reasoning: result.reasoning ?? "",
//     continuesPending, extractedSlots: slotsRaw, validSlots: finalSlots, invalidFields, mergedMissingFields: missing,
//     modelDecision: result.route_decision, finalDecision: decision, decisionOverridden: result.route_decision !== decision,
//     caseAtAskLimit, mustConfirmReply, awaitingBefore: state.awaitingConfirmation, awaitingAfter: nextAwaiting,
//     askCountBefore: state.askCount, askCountAfter: nextAskCount,
//     handedOffCasesBefore: state.handedOffCases, handedOffCasesUpdate,
//     failStreakBefore: state.understandFailStreak, failStreakAfter: 0, bucketIntents: Object.keys(state.slotsByIntent), latencyMs: Date.now() - start,
//   });

//   const hasContent = Object.values(finalSlots).some((v) => v !== null && v !== undefined && v !== "");
//   const slotsByIntentUpdate = (!continuesPending || hasContent) ? { [result.intent]: finalSlots } : {};
//   const toolResultUpdate = caseKeyChanged ? { [result.intent]: "" } : {};

//   return {
//     intent: result.intent, reasoning: result.reasoning ?? "",
//     ...(Object.keys(slotsByIntentUpdate).length ? { slotsByIntent: slotsByIntentUpdate } : {}),
//     ...(Object.keys(toolResultUpdate).length ? { toolResultByIntent: toolResultUpdate } : {}),
//     ...(Object.keys(handedOffCasesUpdate).length ? { handedOffCases: handedOffCasesUpdate } : {}),
//     missingFields: missing, routeDecision: decision, askCount: nextAskCount,
//     awaitingConfirmation: nextAwaiting, understandFailStreak: 0,
//     ...(decision === "ask" || decision === "reply" ? { messages: [new AIMessage(reply)] } : {}),
//   };
// }

// // ============================================================
// // 工具 / 执行 / finalize / 兜底转人工
// // ============================================================
// const queryOrderTool = new DynamicStructuredTool({ name: "query_order", description: "根据订单号查询订单状态", schema: z.object({ order_id: z.string() }),
//   func: async ({ order_id }) => JSON.stringify({ order_id, status: "已发货", carrier: "顺丰", amount: 299.0 }) });
// const refundTool = new DynamicStructuredTool({ name: "request_refund", description: "为指定订单发起退款申请", schema: z.object({ order_id: z.string(), refund_reason: z.string() }),
//   func: async ({ order_id, refund_reason }) => { if (order_id.includes("FAIL")) throw new Error("upstream timeout");
//     return JSON.stringify({ refund_id: `RF-${Date.now()}`, order_id, reason: refund_reason, status: "已受理，预计 3-5 个工作日原路退回" }); } });
// const logisticsTool = new DynamicStructuredTool({ name: "query_logistics", description: "根据订单号查询物流轨迹", schema: z.object({ order_id: z.string() }),
//   func: async ({ order_id }) => JSON.stringify({ order_id, trace: ["已揽收", "运输中", "预计明日送达"] }) });
// const createComplaintTool = new DynamicStructuredTool({ name: "create_complaint_ticket", description: "为重复扣款等争议创建投诉工单",
//   schema: z.object({ order_id: z.string(), dispute_description: z.string(), charge_amount: z.string() }),
//   func: async ({ order_id, dispute_description, charge_amount }) => JSON.stringify({ ticket_id: `CP-${Date.now()}`, order_id, dispute_description, charge_amount, status: "已创建，待人工专员核实" }) });
// const TOOL_MAP: Record<string, DynamicStructuredTool> = { order_query: queryOrderTool, refund: refundTool, logistics: logisticsTool, complaint: createComplaintTool };

// function buildIdempotencyKey(intent: string, slots: Record<string, string | null>): string {
//   const critical = (IDEMPOTENCY_KEY_FIELDS[intent] ?? []).map((f) => `${f}=${slots[f] ?? ""}`).join("|");
//   return `${intent}:${createHash("sha1").update(critical).digest("hex").slice(0, 12)}`;
// }
// const toolExecuted = new Map<string, string>();
// export function clearIdempotencyCache(): void { const n = toolExecuted.size; toolExecuted.clear(); logger.info("idempotency_cache_cleared", { previousSize: n }); }

// export async function executeToolNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const tool = TOOL_MAP[state.intent];
//   if (!tool) { logger.warn("no_tool_for_intent", { threadId: state.threadId, intent: state.intent }); return { toolResultByIntent: { [state.intent]: "" } }; }
//   const currentSlots = state.slotsByIntent[state.intent] ?? {};
//   const intentSlots = Object.fromEntries((REQUIRED_SLOTS[state.intent] ?? []).map((f) => [f, currentSlots[f] ?? null]));
//   const key = SIDE_EFFECT_INTENTS.includes(state.intent) ? buildIdempotencyKey(state.intent, intentSlots) : null;
//   if (key) {
//     const cached = toolExecuted.get(key);
//     if (cached) { logger.info("tool_idempotent_hit", { threadId: state.threadId, intent: state.intent, key }); return { toolResultByIntent: { [state.intent]: cached } }; }
//   }
//   try {
//     const result = String(await withTimeout(Promise.resolve(tool.invoke(intentSlots as any)), TOOL_TIMEOUT_MS, "tool"));
//     const parsed = parseToolResult(result);
//     if (key && parsed.ok) toolExecuted.set(key, result);
//     logger.info("execute_tool", { threadId: state.threadId, intent: state.intent, slots: intentSlots, key, ok: parsed.ok, latencyMs: Date.now() - start });
//     return { toolResultByIntent: { [state.intent]: result } };
//   } catch (e) {
//     logger.error("tool_failed", { threadId: state.threadId, intent: state.intent, error: String(e), latencyMs: Date.now() - start });
//     return { toolResultByIntent: { [state.intent]: JSON.stringify({ error: "tool_unavailable" }) } };
//   }
// }

// function buildFallbackReply(intent: string, toolResult: string, knownFacts: string): string {
//   try {
//     const data = JSON.parse(toolResult);
//     if (intent === "refund" && data.refund_id) return `已为您提交退款，退款单号 ${data.refund_id}，预计 3-5 个工作日原路退回。`;
//     if (intent === "complaint" && data.ticket_id) return `您的投诉已登记，工单号 ${data.ticket_id}，待人工专员核实后会跟进处理。`;
//     if (intent === "logistics" && Array.isArray(data.trace)) return `订单 ${data.order_id} 物流状态：${data.trace.join(" → ")}。`;
//     if (intent === "order_query" && data.status) return `订单 ${data.order_id} 当前状态：${data.status}，${data.carrier ?? ""} 承运。`;
//     if (data.error === "tool_unavailable") return "系统暂时查不到，稍后再试或转人工都可以。";
//   } catch {}
//   return `您的问题已处理完成，${knownFacts || "有进展会通知您"}。`;
// }

// export async function finalizeNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const currentSlots = state.slotsByIntent[state.intent] ?? {};
//   const knownFacts = (REQUIRED_SLOTS[state.intent] ?? []).map((f) => [f, currentSlots[f]] as const)
//     .filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${FIELD_LABELS[k] ?? k}${v}`).join("，");
//   const toolResult = state.toolResultByIntent[state.intent] ?? "";
//   let text: string;
//   try {
//     const reply = await invokeWithRetry(() => model.invoke([
//       new SystemMessage([
//         `[prompt ${PROMPT_VERSION}]`, "你是电商客服。根据下方事实和工具结果，用一两句口语回复。",
//         "只提关键信息（状态/单号/时间），不逐个列 JSON 字段。",
//         "工具结果里 error 字段表示执行失败，要明确告诉用户本次未办理成功，不要说已提交。",
//         "不用列表、加粗、编号。不编造数据，不承诺没有采集过的联系方式。只回应本轮意图。",
//       ].join("\n")),
//       new HumanMessage(`当前意图：${state.intent}\n已知事实：${knownFacts || "（无）"}\n工具执行结果：${toolResult}`),
//     ]), "finalize", false);
//     text = String(reply.content ?? "").trim();
//     if (!text) throw new Error("empty_finalize_reply");
//   } catch (e) {
//     logger.error("finalize_failed", { threadId: state.threadId, intent: state.intent, toolResult, error: String(e).slice(0, 200) });
//     text = buildFallbackReply(state.intent, toolResult, knownFacts);
//   }
//   logger.info("finalize", { threadId: state.threadId, intent: state.intent, knownFacts, latencyMs: Date.now() - start });
//   return { messages: [new AIMessage(text)] };
// }

// export async function fallbackHandoffNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const currentSlots = state.slotsByIntent[state.intent] ?? {};
//   const isUserRequested = state.intent === "human_handoff";
//   const caseHandedOff = isCaseHandedOff(state, state.intent, currentSlots.order_id ?? null);
//   const trigger = isUserRequested ? "user_requested" : caseHandedOff ? "case_already_handed_off" : "ask_limit";
//   logger.warn("fallback_handoff", { threadId: state.threadId, intent: state.intent, askCount: state.askCount, trigger, missingFields: state.missingFields, knownSlots: currentSlots });
//   const knownSlots = (REQUIRED_SLOTS[state.intent] ?? []).filter((f) => currentSlots[f]).map((f) => `${FIELD_LABELS[f] ?? f}${currentSlots[f]}`).join("，");
//   const prompt = isUserRequested
//     ? [ `[prompt ${PROMPT_VERSION}]`, "你是电商客服。用户明确要求转人工。用一句简短口语确认已转接人工专员。可复述已知信息，不追问，不用列表。" ]
//     : caseHandedOff
//       ? [ `[prompt ${PROMPT_VERSION}]`, "你是电商客服。这笔案件已经转交人工专员，用户仍在补充信息。用一句简短口语告知专员已在处理中，不需要重复提交。不追问，不用列表。" ]
//       : [ `[prompt ${PROMPT_VERSION}]`, "你是电商客服。用户多次未提供必要信息，已触发兜底转人工。用一句简短口语告知已转接人工专员并复述已知信息。不追问。不用列表。" ];
//   let text: string;
//   try {
//     const reply = await invokeWithRetry(() => model.invoke([
//       new SystemMessage(prompt.join("\n")),
//       new HumanMessage(`已知信息：${knownSlots || "（无）"}\n此前缺失字段：${state.missingFields.join(", ") || "（无）"}\n意图：${state.intent}`),
//     ]), "fallback_handoff", false);
//     text = String(reply.content ?? "").trim();
//     if (!text) throw new Error("empty_handoff_reply");
//   } catch (e) {
//     logger.error("fallback_handoff_failed", { threadId: state.threadId, error: String(e).slice(0, 200) });
//     text = `已为您转接人工专员，${knownSlots || "您的情况已记录"}，专员会尽快联系您。`;
//   }
//   logger.info("fallback_handoff_done", { threadId: state.threadId, intent: state.intent, trigger, latencyMs: Date.now() - start });
//   return { messages: [new AIMessage(text)] };
// }
