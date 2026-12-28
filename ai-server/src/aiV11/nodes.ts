// import { ChatOpenAI } from "@langchain/openai";
// import { SystemMessage, HumanMessage, AIMessage } from "@langchain/core/messages";
// import { DynamicStructuredTool } from "@langchain/core/tools";
// import { z } from "zod";
// import { createHash } from "node:crypto";
// import {
//   SupportState, UnderstandSchema,
//   REQUIRED_SLOTS, MAX_ASK_COUNT, PROMPT_VERSION,
//   TOOL_INTENTS, SIDE_EFFECT_INTENTS, IDEMPOTENCY_KEY_FIELDS,
//   validateSlots, SLOT_FORMAT_HINTS, UNDERSTAND_TIMEOUT_MS,
//   FIELD_LABELS,
// } from "./state";
// import { logger } from "./logger";

// export const GLM_API_KEY = "pk-bnrbthbmvkvxegstscknxiipbelullhrmkbhtivlaqobjweg";
// export const BASE_URL = "https://api.siliconflow.cn/v1";
// // export const MODEL_NAME = "zai-org/GLM-5.3-Flash";
// export const MODEL_NAME = "deepseek-ai/DeepSeek-V4.1-Flash";

// const baseConfig = {
//   model: MODEL_NAME,
//   temperature: 0.1,
//   maxRetries: 0,
//   timeout: UNDERSTAND_TIMEOUT_MS,
//   configuration: { baseURL: BASE_URL, apiKey: GLM_API_KEY },
// };
// const model = new ChatOpenAI(baseConfig);

// async function invokeWithRetry<T>(fn: () => Promise<T>, label: string): Promise<T> {
//   try {
//     return await fn();
//   } catch (e) {
//     const errStr = String(e);
//     if (
//       !/timeout/i.test(errStr) &&
//       /429|5\d\d|ECONNRESET|fetch failed/i.test(errStr)
//     ) {
//       logger.warn("llm_retry", { label, error: errStr.slice(0, 200) });
//       return await fn();
//     }
//     throw e;
//   }
// }

// function parseToolResult(result: string): { ok: boolean; data?: any } {
//   if (!result) return { ok: false };
//   try {
//     const data = JSON.parse(result);
//     if (data.error) return { ok: false, data };
//     return { ok: true, data };
//   } catch {
//     return { ok: true };
//   }
// }

// function isAlreadyExecutedForCurrentCase(
//   state: typeof SupportState.State,
//   intent: string,
//   currentOrderId: string | null
// ): boolean {
//   const tr = state.toolResultByIntent[intent] ?? "";
//   const parsed = parseToolResult(tr);
//   if (!parsed.ok) return false;
//   const data = parsed.data;
//   if (!data) return false;
//   if (data.order_id) {
//     return data.order_id === currentOrderId;
//   }
//   return true;
// }

// const understander = model.withStructuredOutput(UnderstandSchema, {
//   method: "jsonMode",   // 或 "functionCalling"/"jsonMode"
// });

// // ============================================================
// // 合并理解节点（v12）
// // ============================================================
// export async function understandNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const atAskLimit = state.askCount >= MAX_ASK_COUNT;

//   const allBucketsSummary =
//     Object.entries(state.slotsByIntent)
//       .map(([intent, slots]) => {
//         const known = Object.entries(slots)
//           .filter(([, v]) => v !== null && v !== undefined && v !== "")
//           .map(([k, v]) => `${k}=${v}`)
//           .join(", ");
//         return known ? `  ${intent}: ${known}` : null;
//       })
//       .filter(Boolean)
//       .join("\n") || "（无）";

//   // ═══════════════════════════════════════════════════════════
//   // 修复核心：所有意图的 toolResult 摘要（与 fallback 对齐）
//   // 之前只有 state.toolResultByIntent[state.intent]，导致用户问"退款单是哪笔"
//   // 时，LLM 只看得到 complaint 的工单，看不到 refund 的退款单，说"没有退款单"
//   // ═══════════════════════════════════════════════════════════
//   const allToolResultsSummary =
//     Object.entries(state.toolResultByIntent)
//       .filter(([, v]) => v)
//       .map(([intent, r]) => `  ${intent}: ${r.slice(0, 200)}`)
//       .join("\n") || "（无）";

//   const lastUserText =
//     [...state.messages].reverse().find((m) => m instanceof HumanMessage)
//       ?.content?.toString().trim() ?? "";

//   const lastAssistantText =
//     [...state.messages].reverse().find((m) => m instanceof AIMessage)
//       ?.content?.toString().trim() ?? "";

//   const executionStatus = Object.entries(state.toolResultByIntent)
//     .filter(([, v]) => v)
//     .map(([intent]) => `  ${intent}: 已执行`)
//     .join("\n") || "（无）";

//   const pendingExecutions = Object.keys(state.slotsByIntent)
//     .filter((intent) => {
//         const slots = state.slotsByIntent[intent] ?? {};
//         const hasFields = Object.values(slots).some((v) => v !== null && v !== undefined && v !== "");
//         return hasFields && !state.toolResultByIntent[intent];
//     })
//     .map((intent) => `  ${intent}: 字段齐全但未执行（无工具结果）`)
//     .join("\n") || "（无）";

//   const stateBlock = [
//     `上一轮意图：${state.intent || "（无）"}`,
//     `待补字段：${state.missingFields.join(", ") || "（无）"}`,
//     `等待确认：${state.awaitingConfirmation ? "是" : "否"}`,
//     `上一轮工具结果：${state.toolResultByIntent[state.intent] || "（无）"}`,
//     `上一轮客服回复：${lastAssistantText || "（无）"}`,
//     `已追问次数：${state.askCount}/${MAX_ASK_COUNT}${atAskLimit ? "（达上限，本轮若仍缺字段将转人工）" : ""}`,
//     state.handedOff ? "⚠️ 已转人工：用户已在人工服务中，如提新问题请提示稍候" : "",
//     "",
//     "【各意图桶】",
//     allBucketsSummary,
//     "",
//     // ═══ 新增：注入所有工具结果 ═══
//     "【各意图工具结果（可引用，含已执行过的退款单号/工单号/物流查询结果）】",
//     allToolResultsSummary,
//     "",
//     "【各意图执行状态（有工具结果=已执行，无=未执行）】",
//     "已执行：",
//     executionStatus,
//     "未执行（字段齐全但还没调工具）：",
//     pendingExecutions,
//     "",
//     "【本轮用户输入】",
//     `"${lastUserText}"`,
//   ].filter(Boolean).join("\n");

//   const currentIntentFields = state.intent
//     ? REQUIRED_SLOTS[state.intent] ?? []
//     : [];

//   const formatRules = currentIntentFields
//     .filter((f) => SLOT_FORMAT_HINTS[f])
//     .map((f) => `  - ${f}: ${SLOT_FORMAT_HINTS[f]}`)
//     .join("\n");

//   const recentMessages = state.messages.slice(-4);

//   logger.info("understand_input", {
//     threadId: state.threadId,
//     totalMessages: state.messages.length,
//     sentMessages: recentMessages.length,
//     awaitingConfirmation: state.awaitingConfirmation,
//     atAskLimit,
//     handedOff: state.handedOff,
//     failStreak: state.understandFailStreak,
//     bucketIntents: Object.keys(state.slotsByIntent),
//     toolResultIntents: Object.keys(state.toolResultByIntent).filter(
//       (k) => state.toolResultByIntent[k]
//     ),
//   });

//   let result: z.infer<typeof UnderstandSchema>;

//   try {
//     result = await invokeWithRetry(
//       () =>
//         understander.invoke([
//           new SystemMessage(
//             [
//               `[prompt ${PROMPT_VERSION}]`,
//               "**必须返回结构化 JSON**，即使简单确认/陈述也必须走 schema 输出，不能只返回自然语言。",
//               "你是电商客服理解器。一次完成：意图 + 动作模式 + 连续性 + 槽位 + 决策 + 回复。",
//               "",
//               "【当前会话状态】",
//               stateBlock,
//               "",
//               "【意图 intent】order_query / refund / logistics / complaint / human_handoff / product_consult / unclear",
//               "投诉、转人工也需先采集事实。超出电商范围（天气、写诗、闲聊）判 unclear。",
//               "",
//               "【动作模式 action_mode】",
//               "  inquiry = 询问 (如：能不能/可以吗/能退吗）→ route_decision 必须 reply",
//               "  request = 要求执行（如：我要/帮我/申请/确认/给我退）→ 可 complete",
//               "  cancel  = 明确取消（如：算了/不退了/不投诉了）→ reply 确认取消",
//               "  other   = 其他（如：查询/陈述/澄清/补充字段）",
//               "",
//               "【必采字段】",
//               `  当前意图 ${state.intent || "（待判）"} 需要：${currentIntentFields.join(", ") || "无"}`,
//               "  order_query/logistics: order_id",
//               "  refund: order_id, refund_reason",
//               "  complaint: order_id, dispute_description, charge_amount",
//               "  其他: 无",
//               "",
//               "【字段格式】（仅当前意图）",
//               formatRules || "  （当前意图无需格式校验）",
//               "",
//               "【字段提取】只能从【本轮用户输入】提取。回指（刚才那个/前面那笔）可从历史取最近值。历史里其他订单号不能默认沿用。格式校验由代码负责，你只原样提取。",
//               "",
//               "【continuity 判断 continues_pending】",
//               "true：补充当前意图字段 / 确认 / 追问已执行结果 / 回指之前意图 / 延续当前话题",
//               "false：首轮 / 切换话题 / 新意图 / 同意图新开一单 / 明确取消",
//               "",
//               "【等待确认规则】",
//               "等待确认=是 且本轮 request 且字段齐全 → complete（用户确认了）",
//               "等待确认=是 且本轮 cancel → reply 确认取消",
//               "等待确认=是 且本轮其他 → reply 继续确认",
//               "等待确认=否 且字段齐全且 intent∈{refund,complaint} → 即使 request 也先 reply 确认（防绕过）",
//               "等待确认=否 且字段齐全且 intent∈{refund,complaint} 且【未执行】→ 必须 reply 且 reply 必须包含\"确认要提交吗\"\"可以帮您提交吗\"\"要现在办吗\"之一",
//               "绝不能说\"已记录\"\"已提交\"\"已受理\"\"已处理\"——这些词只能引用【各意图工具结果】里出现过的单号",
//               "如果用户问\"什么时候能处理/多久到账\"但对应意图在【未执行】列表里，必须纠正：\"还没提交哦，要现在帮您提交吗？\"",
//               "不要顺着用户的\"已提交\"假设说，只基于【各意图执行状态】说",
//               "已执行过（上一轮工具结果有成功单号）且 continues_pending=true 且同一订单 → reply 告知已完成，不重新执行",
//               "",
//               "【特殊情况】",
//               "  - 追问已执行结果（多久好/到账了吗）→ intent 保持，continues_pending=true，reply 基于工具结果答",
//               // ═══ 新增引导 ═══
//               "  - 用户问\"退款单是哪笔/工单号是什么/上次那个单号/XX记录\"→ 从【各意图工具结果】里找对应单号直接回答",
//               "    不要因为当前 intent 不是那个意图就说\"没有\"或\"看不到\"；只有该意图确实从未执行过才说没有",
//               "    如果用户问\"退款单\"但 refund 桶有退款记录 → 直接引用 refund 的 refund_id；不要看 complaint 的 ticket_id",
//               // ═══ 新增结束 ═══
//             //   "  - 元问题（对话历史/系统逻辑/算术/你能做什么）→ intent=unclear，continues_pending=false，reply=\"处理不了，我是电商客服\"，不要声称\"看不到历史\"",
//               "  - 元问题（如：对话历史/系统逻辑/算术）→ intent=unclear，continues_pending=false，reply=\"处理不了，我是电商客服\"，不要声称\"看不到历史\"",
//               "  - 用户问能力范围（\"你能做什么\"\"你都有啥功能\"\"你能帮我干嘛\"）→ intent=unclear，continues_pending=false，reply=\"我能帮您查订单、查物流、办退款、登记投诉，您想办哪件事？\"",
//               "  - 已达追问上限且仍缺字段 → route_decision=handoff",
//               "",
//               "【route_decision】",
//               "  ask — 缺字段，reply 是追问",
//               "  complete — 字段齐全调工具，reply 留空",
//               "  reply — 直接回复（咨询/澄清/后续/确认/取消/超范围）",
//               "  handoff — 达上限仍缺字段 / 用户明确转人工",
//               "",
//               "【reply 风格】口语，1-3 句，不用列表/加粗/编号。追问直接点明需要什么，不重复用户已说过的话。不要以\"如有问题随时联系\"结尾。unclear 时不主动复述历史订单/物流信息。",
//               "",
//               "边界示例：能不能退→inquiry；我要退款→request；算了→cancel；天气→unclear/other",
//             ].join("\n")
//           ),
//           ...recentMessages,
//         ]),
//       "understand"
//     );
//   } catch (e) {
//     logger.error("understand_failed", {
//       threadId: state.threadId,
//       error: String(e).slice(0, 200),
//       intent: state.intent,
//       atAskLimit,
//       failStreakBefore: state.understandFailStreak,
//       latencyMs: Date.now() - start,
//     });

//     const nextStreak = state.understandFailStreak + 1;

//     if (nextStreak >= 2) {
//       logger.warn("understand_fail_streak", {
//         threadId: state.threadId,
//         failStreak: nextStreak,
//       });
//       return {
//         routeDecision: "reply" as const,
//         askCount: state.askCount,
//         awaitingConfirmation: state.awaitingConfirmation,
//         understandFailStreak: nextStreak,
//         messages: [new AIMessage("我这边连续卡了两次，可能服务不稳定。您稍后再试，或者输入\"转人工\"。")],
//       };
//     }

//     // 第 1 次失败：降级，注入桶状态
//     try {
//       const allToolResults = Object.entries(state.toolResultByIntent)
//         .filter(([, v]) => v)
//         .map(([intent, r]) => `  ${intent}: ${r.slice(0, 200)}`)
//         .join("\n") || "（无）";

//       const allBuckets = Object.entries(state.slotsByIntent)
//         .map(([intent, slots]) => {
//           const known = Object.entries(slots)
//             .filter(([, v]) => v !== null && v !== undefined && v !== "")
//             .map(([k, v]) => `${k}=${v}`)
//             .join(", ");
//           return known ? `  ${intent}: ${known}` : null;
//         })
//         .filter(Boolean)
//         .join("\n") || "（无）";

//       const fallbackReply = await invokeWithRetry(
//         () =>
//           model.invoke([
//             new SystemMessage(
//               [
//                 `[prompt ${PROMPT_VERSION} 降级]`,
//                 "你是电商客服。系统识别出错，请根据下方已知状态回答用户，1-2 句。",
//                 "",
//                 "【历史工具结果（可引用）】",
//                 allToolResults,
//                 "【各意图已采集槽位】",
//                 allBuckets,
//                 `【当前继承意图】${state.intent || "（无）"}（注意：本轮意图识别失败，这个意图可能不准，以用户本轮消息为准）`,
//                 "",
//                 "如果用户问已执行结果的后续（多久好/单号是什么/处理了吗），直接从工具结果回答，不要要求用户重新提供信息。",
//                 "如果是闲聊或超范围，说明只处理电商问题。",
//                 "不要承诺\"我这就去查\"\"马上帮您核实\"等未执行的操作。",
//                 "【关键】没有对应工具结果时，绝不能说\"已记录\"\"已提交\"\"已受理\"\"已处理\"——这些词只能引用 toolResult 里出现过的工单号/退款单号。",
//                 "如果用户刚补充了字段但 intent 还没执行（toolResult 里没有），说\"我确认一下您说的信息，还差最后一步确认\"。",
//                 "如果用户说\"什么时候能处理\"但没有 toolResult，要纠正用户：\"还没正式提交哦，要现在帮您提交吗？\"",
//                 "如果确实无法回答，说\"我这边卡了一下，您再说一次\"。",
//                 "不要用列表、加粗、编号。",
//               ].join("\n")
//             ),
//             ...state.messages.slice(-4),
//           ]),
//         "understand_fallback"
//       );
//       return {
//         routeDecision: "reply" as const,
//         askCount: state.askCount,
//         awaitingConfirmation: state.awaitingConfirmation,
//         understandFailStreak: nextStreak,
//         messages: [new AIMessage(String(fallbackReply.content ?? "").trim())],
//       };
//     } catch (e2) {
//       logger.error("understand_fallback_failed", {
//         threadId: state.threadId,
//         error: String(e2).slice(0, 200),
//       });
//       return {
//         routeDecision: "reply" as const,
//         askCount: state.askCount,
//         awaitingConfirmation: state.awaitingConfirmation,
//         understandFailStreak: nextStreak,
//         messages: [new AIMessage("我这边稍微卡了一下，您再说一次？")],
//       };
//     }
//   }

//   const actionMode = result.action_mode ?? "other";
//   const continuesPending = result.continues_pending ?? false;
//   const slotsRaw = result.slots ?? {};
//   const missingRaw = result.missing_fields ?? [];
//   const replyRaw = result.reply ?? "";
//   const reasoning = result.reasoning ?? "";

//   const rawSlots = result.intent === "unclear" ? {} : slotsRaw;
//   const { valid, invalidFields } = validateSlots(rawSlots);
//   const required = REQUIRED_SLOTS[result.intent] ?? [];

//   const validNonEmpty = Object.fromEntries(
//     Object.entries(valid).filter(([, v]) => v !== null && v !== undefined)
//   );

//   const previousBucket = state.slotsByIntent[result.intent] ?? {};

//   let baseSlots = continuesPending ? previousBucket : {};
//   let caseKeyChanged = false;
//   if (continuesPending) {
//     const prevKey = previousBucket["order_id"];
//     const currKey = validNonEmpty["order_id"];
//     if (prevKey && currKey && prevKey !== currKey) {
//       caseKeyChanged = true;
//       logger.warn("case_key_changed", {
//         threadId: state.threadId,
//         intent: result.intent,
//         prevKey,
//         currKey,
//       });
//       baseSlots = {};
//     }
//   }

//   const finalSlots: Record<string, string | null> = {};
//   for (const field of required) {
//     const validVal = valid[field];
//     finalSlots[field] = (validVal !== null && validVal !== undefined)
//       ? validVal
//       : (baseSlots[field] ?? null);
//   }

//   const missing = result.intent === "unclear"
//     ? []
//     : required.filter((f) => !finalSlots[f]);

// //   const needsTool = TOOL_INTENTS.includes(result.intent);
// //   const isSideEffect = SIDE_EFFECT_INTENTS.includes(result.intent);
// //   const isCancel = actionMode === "cancel";
// //   const alreadyExecuted = isAlreadyExecutedForCurrentCase(
// //     state,
// //     result.intent,
// //     finalSlots.order_id ?? null
// //   );

//   const needsTool = TOOL_INTENTS.includes(result.intent);
//   const isSideEffect = SIDE_EFFECT_INTENTS.includes(result.intent);
//   const isCancel = actionMode === "cancel";
//   const alreadyExecuted =
//     isSideEffect &&
//     isAlreadyExecutedForCurrentCase(
//         state,
//         result.intent,
//         finalSlots.order_id ?? null
//     );

//   let mustConfirmReply = false;
//   let nextAwaiting = false;

//   if (isSideEffect) {
//     if (isCancel) {
//       mustConfirmReply = false;
//       nextAwaiting = false;
//     } else if (alreadyExecuted && continuesPending) {
//       mustConfirmReply = false;
//       nextAwaiting = false;
//     } else if (state.awaitingConfirmation && actionMode === "request" && missing.length === 0) {
//       mustConfirmReply = false;
//       nextAwaiting = false;
//     } else if (state.awaitingConfirmation) {
//       if (missing.length === 0) {
//         mustConfirmReply = true;
//         nextAwaiting = true;
//       } else {
//         mustConfirmReply = false;
//         nextAwaiting = true;
//       }
//     } else if (actionMode === "inquiry" && missing.length === 0 && needsTool) {
//       mustConfirmReply = true;
//       nextAwaiting = true;
//     } else if (missing.length === 0 && needsTool) {
//       mustConfirmReply = true;
//       nextAwaiting = true;
//     } else {
//       mustConfirmReply = false;
//       nextAwaiting = false;
//     }
//   } else {
//     mustConfirmReply = false;
//     nextAwaiting = continuesPending
//       ? (actionMode === "request" || isCancel ? false : state.awaitingConfirmation)
//       : false;
//   }

//   let decision: "ask" | "complete" | "reply" | "handoff";
//   if (result.route_decision === "handoff") {
//     decision = "handoff";
//   } else if (isCancel) {
//     decision = "reply";
//   } else if (alreadyExecuted && continuesPending && isSideEffect) {
//     decision = "reply";
//   } else if (mustConfirmReply) {
//     decision = "reply";
//   } else if (result.route_decision === "reply") {
//     decision = "reply";
//   } else if (missing.length > 0) {
//     decision = "ask";
//   } else if (needsTool) {
//     decision = "complete";
//   } else if (result.intent === "human_handoff") {
//     decision = "complete";
//   } else {
//     decision = "reply";
//   }

//   if (atAskLimit && decision === "ask") {
//     decision = "handoff";
//     logger.warn("ask_limit_forced_handoff", {
//       threadId: state.threadId,
//       intent: result.intent,
//       missingFields: missing,
//     });
//   }

//   let reply = String(replyRaw).trim();

//   if (reply && lastUserText && reply === lastUserText) {
//     logger.warn("understand_echo", { threadId: state.threadId, reply });
//     reply = "";
//   }

//   if ((decision === "ask" || decision === "reply") && !reply) {
//     if (alreadyExecuted && continuesPending && isSideEffect) {
//       const tr = state.toolResultByIntent[result.intent];
//       reply = tr.includes("refund_id")
//         ? "这笔退款已经提交过了，单号之前给过您，还有问题吗？"
//         : "这笔已经处理完了，单号之前给过您，还有问题吗？";
//     } else if (isCancel) {
//       reply = "好的，已取消。有其他需要随时说。";
//     } else if (decision === "ask" && invalidFields.length > 0) {
//       reply = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；") + "。";
//     } else if (decision === "ask") {
//       const labels = missing.map((f) => FIELD_LABELS[f] ?? f).join("、");
//       reply = `麻烦提供一下${labels}。`;
//     } else if (mustConfirmReply) {
//       if (state.awaitingConfirmation) {
//         reply = result.intent === "refund"
//           ? "好的，信息都齐了，确认要提交退款吗？"
//           : "确认要帮您处理吗？";
//       } else {
//         reply = result.intent === "refund"
//           ? "可以申请退款的，您确认一下，我这就帮您提交退款申请？"
//           : "请问您需要我帮您处理吗？";
//       }
//     } else {
//       reply = "请问有什么可以帮您？";
//     }
//   }

//   let nextAskCount: number;
//   if (decision === "handoff" || isCancel) {
//     nextAskCount = 0;
//   } else if (decision === "ask") {
//     nextAskCount = result.intent === state.intent ? state.askCount + 1 : 1;
//   } else if (decision === "reply" && result.intent === state.intent && continuesPending) {
//     nextAskCount = state.askCount;
//   } else {
//     nextAskCount = 0;
//   }

//   const nextHandedOff = decision === "handoff"
//     ? true
//     : continuesPending
//       ? state.handedOff
//       : false;

//   if (isSideEffect && decision === "complete" && !state.awaitingConfirmation && !alreadyExecuted) {
//     logger.warn("side_effect_without_confirmation", {
//       threadId: state.threadId,
//       intent: result.intent,
//       lastUserText: lastUserText.slice(0, 100),
//     });
//   }

//   logger.info("understand", {
//     threadId: state.threadId,
//     intent: result.intent,
//     actionMode,
//     isCancel,
//     alreadyExecuted,
//     caseKeyChanged,
//     reasoning,
//     continuesPending,
//     extractedSlots: slotsRaw,
//     validSlots: finalSlots,
//     invalidFields,
//     mergedMissingFields: missing,
//     modelDecision: result.route_decision,
//     finalDecision: decision,
//     decisionOverridden: result.route_decision !== decision,
//     atAskLimit,
//     mustConfirmReply,
//     awaitingBefore: state.awaitingConfirmation,
//     awaitingAfter: nextAwaiting,
//     askCountBefore: state.askCount,
//     askCountAfter: nextAskCount,
//     handedOffBefore: state.handedOff,
//     handedOffAfter: nextHandedOff,
//     failStreakBefore: state.understandFailStreak,
//     failStreakAfter: 0,
//     bucketIntents: Object.keys(state.slotsByIntent),
//     toolResultIntents: Object.keys(state.toolResultByIntent).filter(
//       (k) => state.toolResultByIntent[k]
//     ),
//     latencyMs: Date.now() - start,
//   });

//   const hasContent = Object.values(finalSlots).some(
//     (v) => v !== null && v !== undefined && v !== ""
//   );
//   const shouldWriteBucket = !continuesPending || hasContent;
//   const slotsByIntentUpdate = shouldWriteBucket
//     ? { [result.intent]: finalSlots }
//     : {};

//   return {
//     intent: result.intent,
//     reasoning,
//     ...(Object.keys(slotsByIntentUpdate).length > 0 ? { slotsByIntent: slotsByIntentUpdate } : {}),
//     missingFields: missing,
//     routeDecision: decision,
//     askCount: nextAskCount,
//     awaitingConfirmation: nextAwaiting,
//     handedOff: nextHandedOff,
//     understandFailStreak: 0,
//     ...(decision === "ask" || decision === "reply"
//       ? { messages: [new AIMessage(reply)] }
//       : {}),
//   };
// }

// // ============================================================
// // 工具（不变）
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
//   func: async ({ order_id, refund_reason }) => {
//     if (order_id.includes("FAIL")) {
//       throw new Error("upstream timeout");
//     }
//     return JSON.stringify({ refund_id: `RF-${Date.now()}`, order_id, reason: refund_reason, status: "已受理，预计 3-5 个工作日原路退回" });
//   },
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

// function buildIdempotencyKey(
//   intent: string,
//   slots: Record<string, string | null>
// ): string {
//   const fields = IDEMPOTENCY_KEY_FIELDS[intent] ?? [];
//   const critical = fields.map((f) => `${f}=${slots[f] ?? ""}`).join("|");
//   const h = createHash("sha1").update(critical).digest("hex").slice(0, 12);
//   return `${intent}:${h}`;
// }

// const toolExecuted = new Map<string, string>();

// export function clearIdempotencyCache(): void {
//   const size = toolExecuted.size;
//   toolExecuted.clear();
//   logger.info("idempotency_cache_cleared", { previousSize: size });
// }

// export async function executeToolNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const tool = TOOL_MAP[state.intent];
//   if (!tool) {
//     logger.warn("no_tool_for_intent", { threadId: state.threadId, intent: state.intent });
//     return { toolResultByIntent: { [state.intent]: "" } };
//   }

//   const currentSlots = state.slotsByIntent[state.intent] ?? {};
//   const intentSlots = Object.fromEntries(
//     (REQUIRED_SLOTS[state.intent] ?? []).map((f) => [f, currentSlots[f] ?? null])
//   );

//   const isSideEffect = SIDE_EFFECT_INTENTS.includes(state.intent);
//   const key = isSideEffect ? buildIdempotencyKey(state.intent, intentSlots) : null;

//   if (key) {
//     const cached = toolExecuted.get(key);
//     if (cached) {
//       logger.info("tool_idempotent_hit", {
//         threadId: state.threadId, intent: state.intent, key,
//         latencyMs: Date.now() - start,
//       });
//       return { toolResultByIntent: { [state.intent]: cached } };
//     }
//   }

//   try {
//     const result = String(await tool.invoke(intentSlots as any));
//     const parsed = parseToolResult(result);
//     if (key && parsed.ok) toolExecuted.set(key, result);
//     logger.info("execute_tool", {
//       threadId: state.threadId, intent: state.intent,
//       slots: intentSlots, key, ok: parsed.ok, latencyMs: Date.now() - start,
//     });
//     return { toolResultByIntent: { [state.intent]: result } };
//   } catch (e) {
//     logger.error("tool_failed", {
//       threadId: state.threadId, intent: state.intent, error: String(e),
//     });
//     return { toolResultByIntent: { [state.intent]: JSON.stringify({ error: "tool_unavailable" }) } };
//   }
// }

// function buildFallbackReply(intent: string, toolResult: string, knownFacts: string): string {
//   try {
//     const data = JSON.parse(toolResult);
//     if (intent === "refund" && data.refund_id) {
//       return `已为您提交退款，退款单号 ${data.refund_id}，${knownFacts || "详情已记录"}，预计 3-5 个工作日原路退回。`;
//     }
//     if (intent === "complaint" && data.ticket_id) {
//       return `您的投诉已登记，工单号 ${data.ticket_id}，待人工专员核实后会跟进处理。`;
//     }
//     if (intent === "logistics" && Array.isArray(data.trace)) {
//       return `订单 ${data.order_id} 物流状态：${data.trace.join(" → ")}。`;
//     }
//     if (intent === "order_query" && data.status) {
//       return `订单 ${data.order_id} 当前状态：${data.status}，${data.carrier ?? ""} 承运。`;
//     }
//     if (data.error === "tool_unavailable") {
//       return "系统暂时查不到，稍后再试或转人工都可以。";
//     }
//   } catch {}
//   return `您的问题已处理完成，${knownFacts || "有进展会通知您"}。`;
// }

// export async function finalizeNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const currentSlots = state.slotsByIntent[state.intent] ?? {};
//   const knownFacts = (REQUIRED_SLOTS[state.intent] ?? [])
//     .map((f) => [f, currentSlots[f]] as const)
//     .filter(([, v]) => v !== null && v !== undefined && v !== "")
//     .map(([k, v]) => `${k}=${v}`)
//     .join(", ");

//   const toolResult = state.toolResultByIntent[state.intent] ?? "";

//   let text: string;
//   try {
//     const reply = await invokeWithRetry(
//       () => model.invoke([
//         new SystemMessage([
//           `[prompt ${PROMPT_VERSION}]`,
//           "你是电商客服。根据下方事实和工具结果，用一两句口语回复。",
//           "只提关键信息（状态/单号/时间），不逐个列 JSON 字段。",
//           "不用列表、加粗、编号。不编造数据。",
//           "只回应本轮意图，不主动关联其他订单或话题。",
//         ].join("\n")),
//         new HumanMessage([
//           `当前意图：${state.intent}`,
//           `已知事实：${knownFacts || "（无）"}`,
//           `工具执行结果：${toolResult}`,
//         ].join("\n")),
//       ]),
//       "finalize"
//     );
//     text = String(reply.content ?? "").trim();
//   } catch (e) {
//     logger.error("finalize_failed", {
//       threadId: state.threadId, intent: state.intent,
//       toolResult, error: String(e).slice(0, 200),
//       latencyMs: Date.now() - start,
//     });
//     text = buildFallbackReply(state.intent, toolResult, knownFacts);
//   }

//   logger.info("finalize", {
//     threadId: state.threadId, intent: state.intent,
//     knownFacts, latencyMs: Date.now() - start,
//   });
//   return { messages: [new AIMessage(text)] };
// }

// export async function fallbackHandoffNode(state: typeof SupportState.State) {
//   const start = Date.now();
//   const currentSlots = state.slotsByIntent[state.intent] ?? {};
//   const isUserRequested = state.intent === "human_handoff";

//   logger.warn("fallback_handoff", {
//     threadId: state.threadId, intent: state.intent,
//     askCount: state.askCount,
//     trigger: isUserRequested ? "user_requested" : "ask_limit",
//     missingFields: state.missingFields,
//     knownSlots: currentSlots,
//   });

//   const knownSlots = Object.entries(currentSlots)
//     .filter(([, v]) => v !== null && v !== undefined && v !== "")
//     .map(([k, v]) => `${k}=${v}`)
//     .join(", ");

//   const prompt = isUserRequested
//     ? [
//         `[prompt ${PROMPT_VERSION}]`,
//         "你是电商客服。用户明确要求转人工。用一句简短口语确认已转接人工专员。可复述已知信息，不追问，不用列表。",
//       ]
//     : [
//         `[prompt ${PROMPT_VERSION}]`,
//         "你是电商客服。用户多次未提供必要信息，已触发兜底转人工。",
//         "用一句简短口语告知已转接人工专员并复述已知信息。不追问。不用列表。",
//       ];

//   let text: string;
//   try {
//     const reply = await invokeWithRetry(
//       () => model.invoke([
//         new SystemMessage(prompt.join("\n")),
//         new HumanMessage([
//           `已知信息：${knownSlots || "（无）"}`,
//           `此前缺失字段：${state.missingFields.join(", ") || "（无）"}`,
//           `意图：${state.intent}`,
//         ].join("\n")),
//       ]),
//       "fallback_handoff"
//     );
//     text = String(reply.content ?? "").trim();
//   } catch (e) {
//     logger.error("fallback_handoff_failed", {
//       threadId: state.threadId, error: String(e).slice(0, 200),
//     });
//     text = `已为您转接人工专员，${knownSlots || "您的情况已记录"}，专员会尽快联系您。`;
//   }

//   logger.info("fallback_handoff_done", {
//     threadId: state.threadId, intent: state.intent,
//     trigger: isUserRequested ? "user_requested" : "ask_limit",
//     latencyMs: Date.now() - start,
//   });
//   return { messages: [new AIMessage(text)] };
// }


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

// export const GLM_API_KEY = process.env.SILICONFLOW_API_KEY ?? "";
// if (!GLM_API_KEY) throw new Error("SILICONFLOW_API_KEY env required");

// export const BASE_URL = "https://api.siliconflow.cn/v1";
// export const MODEL_NAME = process.env.MODEL_NAME ?? "deepseek-ai/DeepSeek-V4.1-Flash";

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
    if (retryOnTransient && !isTimeout && (isRateLimit || isConnectionError)) {
      logger.warn("llm_retry", { label, error: errStr.slice(0, 200) });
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
// 合并理解节点（v15.2）
// ============================================================
export async function understandNode(state: typeof SupportState.State) {
  const start = Date.now();
  const threadAtAskLimit = state.askCount >= MAX_ASK_COUNT;

  const allBucketsSummary = Object.entries(state.slotsByIntent).map(([i, slots]) => { const k = summarizeSlots(slots); return k ? ` ${i}: ${k}` : null; }).filter(Boolean).join("\n") || "（无）";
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
        "",
        "【动作模式 action_mode】",
        " inquiry = 询问（能不能/可以吗/能退吗）→ route_decision 必须 reply",
        " request = 要求执行（我要/帮我/申请/确认/给我退/再试一次）→ 可 complete",
        " cancel = 明确取消（算了/不退了/不投诉了）→ reply 确认取消",
        " other = 其他（查询/陈述/澄清/补充字段）",
        "",
        "【必采字段】",
        ` 当前意图 ${state.intent || "（待判）"} 需要：${currentIntentFields.join(", ") || "无"}`,
        " order_query/logistics: order_id", " refund: order_id, refund_reason",
        " complaint: order_id, dispute_description, charge_amount", " 其他: 无",
        "",
        "【字段格式】（仅当前意图）", formatRules || " （当前意图无需格式校验）",
        "",
        "【字段提取】只能从【本轮用户输入】提取。回指（刚才那个/前面那笔）可从历史取最近值。历史里其他订单号不能默认沿用。格式校验由代码负责，你只原样提取。",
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
        "用户说\"订单找不到/不记得订单号\"时，能给的帮助只有两类：",
        "  1. 通用渠道建议：\"可以在支付账单、购买平台的订单记录里找一下订单号\"",
        "  2. 如果系统支持其他字段（refund_reason/charge_amount 等），说明用这些字段也能继续",
        "不能承诺\"发我手机号我就能查到\"——系统做不到",
        "",
        "【不编造】",
        " 不要承诺未执行的操作（\"我这就去查\"\"马上帮您核实\"）。",
        " 不要承诺没有采集过的渠道（\"会用您预留的电话联系\"\"短信通知\"）。",
        " 不要编造系统没有的能力（用手机号查订单）。",
        "",
        "【route_decision】",
        " ask — 缺字段，reply 是追问",
        " complete — 字段齐全调工具，reply 留空",
        " reply — 直接回复（咨询/澄清/后续/确认/取消/超范围）",
        " handoff — 达上限仍缺字段 / 用户明确转人工",
        "",
        "【reply 风格】口语，1-3 句，不用列表/加粗/编号。追问只点明需要什么，不夹带无关承诺。确认执行时必须复述全部已采集字段。不要以\"如有问题随时联系\"结尾。unclear 时不主动复述历史订单/物流信息。",
        "",
        "边界示例：能不能退→inquiry；我要退款→request；算了→cancel；天气→unclear/other",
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

  // ── 主路径（optional 字段全部有 ?? 默认值）──
  const actionMode = result.action_mode ?? "other";
  const continuesPending = result.continues_pending ?? false;
  const slotsRaw = result.slots ?? {};
  const rawSlots = result.intent === "unclear" ? {} : slotsRaw;
  const { valid, invalidFields } = validateSlots(rawSlots as Record<string, unknown>);
  const required = REQUIRED_SLOTS[result.intent] ?? [];
  const previousBucket = state.slotsByIntent[result.intent] ?? {};

  let baseSlots: Record<string, string | null> = continuesPending ? previousBucket : {};
  let caseKeyChanged = false;
  if (continuesPending) {
    const prevKey = previousBucket["order_id"], currKey = valid["order_id"];
    if (prevKey && currKey && prevKey !== currKey) { caseKeyChanged = true; logger.warn("case_key_changed", { threadId: state.threadId, intent: result.intent, prevKey, currKey }); baseSlots = {}; }
  }
  const finalSlots: Record<string, string | null> = {};
  for (const field of required) finalSlots[field] = valid[field] ?? baseSlots[field] ?? null;
  const missing = result.intent === "unclear" ? [] : required.filter((f) => !finalSlots[f]);
  const currentOrderId = finalSlots.order_id ?? null;

  const needsTool = TOOL_INTENTS.includes(result.intent);
  const isSideEffect = SIDE_EFFECT_INTENTS.includes(result.intent);
  const isCancel = actionMode === "cancel";
  const alreadyExecuted = isAlreadyExecutedForCurrentCase(state, result.intent, currentOrderId);
  const caseHandedOff = isCaseHandedOff(state, result.intent, currentOrderId);
  const lastFailed = !!state.toolResultByIntent[result.intent] && !parseToolResult(state.toolResultByIntent[result.intent]).ok;
  const awaitingNow = state.awaitingConfirmation || lastFailed;
  const modelReply = String(result.reply ?? "").trim();
  const caseAtAskLimit = state.askCount >= MAX_ASK_COUNT || caseHandedOff;

  let mustConfirmReply = false, nextAwaiting = false;
  if (isSideEffect) {
    if (isCancel) { mustConfirmReply = false; nextAwaiting = false; }
    else if (caseHandedOff && actionMode === "request") { mustConfirmReply = false; nextAwaiting = false; }
    else if (alreadyExecuted && continuesPending) { mustConfirmReply = false; nextAwaiting = false; }
    else if (awaitingNow && actionMode === "request" && missing.length === 0) { mustConfirmReply = false; nextAwaiting = false; }
    else if (awaitingNow && result.route_decision === "reply" && modelReply) { mustConfirmReply = false; nextAwaiting = true; }
    else if (awaitingNow) { mustConfirmReply = missing.length === 0; nextAwaiting = true; }
    else if (actionMode === "inquiry" && missing.length === 0 && needsTool) { mustConfirmReply = true; nextAwaiting = true; }
    else if (missing.length === 0 && needsTool) { mustConfirmReply = true; nextAwaiting = true; }
    else { mustConfirmReply = false; nextAwaiting = false; }
  } else {
    mustConfirmReply = false;
    nextAwaiting = continuesPending ? (actionMode === "request" || isCancel ? false : state.awaitingConfirmation) : false;
  }

  let decision: "ask" | "complete" | "reply" | "handoff";
  if (result.route_decision === "handoff") decision = "handoff";
  else if (isCancel) decision = "reply";
  else if (caseHandedOff && isSideEffect && actionMode === "request") decision = "reply";
  else if (alreadyExecuted && continuesPending && isSideEffect) decision = "reply";
  else if (mustConfirmReply) decision = "reply";
  else if (missing.length > 0) decision = "ask";                    // ← 提前
  else if (result.route_decision === "reply") decision = "reply";   // ← 推后
//   else if (result.route_decision === "reply") decision = "reply";
//   else if (missing.length > 0) decision = "ask";
  else if (needsTool) decision = "complete";
  else if (result.intent === "human_handoff") decision = "complete";
  else decision = "reply";

  if (caseAtAskLimit && decision === "ask") {
    decision = "handoff";
    logger.warn("ask_limit_forced_handoff", { threadId: state.threadId, intent: result.intent, missingFields: missing, caseHandedOff });
  }

  let reply = String(result.reply ?? "").trim();
  if (reply && lastUserText && reply === lastUserText) { logger.warn("understand_echo", { threadId: state.threadId, reply }); reply = ""; }

//   if (decision === "ask" && reply) {
//     if (missing.length > 0) {
//       const mentionsMissing = missing.some((f) => reply.includes(FIELD_LABELS[f] ?? f) || reply.includes(f));
//       if (!mentionsMissing) logger.info("ask_reply_mismatch", { threadId: state.threadId, reply: reply.slice(0, 100), missing });
//     }
//     if (invalidFields.length > 0) {
//       reply = `${reply.replace(/[。？！?]\s*$/, "")}（${invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；")}）`;
//     }
//   }
if (decision === "ask" && reply) {
  // 检测 reply 是否引用了 invalidFields 的原始值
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
    reply = "";   // 强制清空，走兜底
  } else if (invalidFields.length > 0) {
    // reply 没引用无效字段，保留主体 + 追加格式提示
    reply = `${reply.replace(/[。？！?]\s*$/, "")}（${invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；")}）`;
  }

  if (missing.length > 0 && reply) {
    const mentionsMissing = missing.some((f) => reply.includes(FIELD_LABELS[f] ?? f) || reply.includes(f));
    if (!mentionsMissing) logger.info("ask_reply_mismatch", { threadId: state.threadId, reply: reply.slice(0, 100), missing });
  }
}

  if ((decision === "ask" || decision === "reply") && !reply) {
    if (caseHandedOff && isSideEffect) {
      reply = `${INTENT_LABELS[result.intent] ?? result.intent}${currentOrderId ? `（${currentOrderId}）` : ""}已转交人工专员处理中，不用重复提交，专员会联系您。`;
    } else if (alreadyExecuted && continuesPending && isSideEffect) {
      reply = (state.toolResultByIntent[result.intent] ?? "").includes("refund_id")
        ? "这笔退款已经提交过了，单号之前给过您，还有问题吗？" : "这笔已经处理完了，单号之前给过您，还有问题吗？";
    } else if (isCancel) reply = "好的，已取消。有其他需要随时说。";
    else if (decision === "ask" && invalidFields.length > 0) reply = invalidFields.map((f) => SLOT_FORMAT_HINTS[f]).join("；") + "。";
    else if (decision === "ask") reply = `麻烦提供一下${missing.map((f) => FIELD_LABELS[f] ?? f).join("、")}。`;
    else if (mustConfirmReply) reply = `为您办理：${required.map((f) => `${FIELD_LABELS[f] ?? f}「${finalSlots[f]}」`).join("，")}——确认提交吗？`;
    else reply = "请问有什么可以帮您？";
  }

  let nextAskCount: number;
  if (decision === "handoff" || isCancel) nextAskCount = 0;
  else if (decision === "ask") nextAskCount = result.intent === state.intent ? state.askCount + 1 : 1;
  else if (decision === "reply" && result.intent === state.intent && continuesPending) nextAskCount = state.askCount;
  else nextAskCount = 0;

  const handedOffCasesUpdate: Record<string, string | null | undefined> = {};
  if (decision === "handoff" && result.intent !== "human_handoff" && result.intent !== "unclear") {
    handedOffCasesUpdate[result.intent] = currentOrderId;
  } else if (caseKeyChanged && state.handedOffCases[result.intent] !== undefined) {
    handedOffCasesUpdate[result.intent] = undefined;
  }

  if (isSideEffect && decision === "complete" && !awaitingNow && !alreadyExecuted) {
    logger.warn("side_effect_without_confirmation", { threadId: state.threadId, intent: result.intent, lastUserText: lastUserText.slice(0, 100) });
  }

  logger.info("understand", {
    threadId: state.threadId, intent: result.intent, actionMode, isCancel, alreadyExecuted, caseHandedOff, lastFailed, caseKeyChanged, reasoning: result.reasoning ?? "",
    continuesPending, extractedSlots: slotsRaw, validSlots: finalSlots, invalidFields, mergedMissingFields: missing,
    modelDecision: result.route_decision, finalDecision: decision, decisionOverridden: result.route_decision !== decision,
    caseAtAskLimit, mustConfirmReply, awaitingBefore: state.awaitingConfirmation, awaitingAfter: nextAwaiting,
    askCountBefore: state.askCount, askCountAfter: nextAskCount,
    handedOffCasesBefore: state.handedOffCases, handedOffCasesUpdate,
    failStreakBefore: state.understandFailStreak, failStreakAfter: 0, bucketIntents: Object.keys(state.slotsByIntent), latencyMs: Date.now() - start,
  });

  const hasContent = Object.values(finalSlots).some((v) => v !== null && v !== undefined && v !== "");
  const slotsByIntentUpdate = (!continuesPending || hasContent) ? { [result.intent]: finalSlots } : {};
  const toolResultUpdate = caseKeyChanged ? { [result.intent]: "" } : {};

  return {
    intent: result.intent, reasoning: result.reasoning ?? "",
    ...(Object.keys(slotsByIntentUpdate).length ? { slotsByIntent: slotsByIntentUpdate } : {}),
    ...(Object.keys(toolResultUpdate).length ? { toolResultByIntent: toolResultUpdate } : {}),
    ...(Object.keys(handedOffCasesUpdate).length ? { handedOffCases: handedOffCasesUpdate } : {}),
    missingFields: missing, routeDecision: decision, askCount: nextAskCount,
    awaitingConfirmation: nextAwaiting, understandFailStreak: 0,
    ...(decision === "ask" || decision === "reply" ? { messages: [new AIMessage(reply)] } : {}),
  };
}

// ============================================================
// 工具 / 执行 / finalize / 兜底转人工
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
  let text: string;
  try {
    const reply = await invokeWithRetry(() => model.invoke([
      new SystemMessage([
        `[prompt ${PROMPT_VERSION}]`, "你是电商客服。根据下方事实和工具结果，用一两句口语回复。",
        "只提关键信息（状态/单号/时间），不逐个列 JSON 字段。",
        "工具结果里 error 字段表示执行失败，要明确告诉用户本次未办理成功，不要说已提交。",
        "不用列表、加粗、编号。不编造数据，不承诺没有采集过的联系方式。只回应本轮意图。",
      ].join("\n")),
      new HumanMessage(`当前意图：${state.intent}\n已知事实：${knownFacts || "（无）"}\n工具执行结果：${toolResult}`),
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
