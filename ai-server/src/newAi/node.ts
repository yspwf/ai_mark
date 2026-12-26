// import { AIMessage, type BaseMessage } from "@langchain/core/messages";
// import { randomUUID } from "node:crypto";
// import { CONFIG, ORDER_FORMAT_REGEX, ORDER_EXTRACT_REGEX } from "./config";
// import { dialogue, type BrainDeps, type UnderstandContext } from "./brain";
// import type { CSStateType, ActionType } from "./state";
// import { executeWriteIdempotent } from "./write-repository";
// import { audit } from "./audit";
// import { ALL_READ_TOOLS, ALL_WRITE_TOOLS, ineligibleReason } from "./tools";
// import { missingSlots, propagateSharedSlots, fillMissingSlots } from "./slots";
// import { searchProducts, matchScenario, SERVICE_POLICIES } from "./products";
// import { currentPromotions } from "./promotions";

// /** ★ 不变量：会话重置出口（/new、handoff 后新会话）必须清全部上下文。
//  * messages 不在这里清——它有追加 reducer，由入口侧用 removeMessages 处理 */
// export function resetSessionContext(): Partial<CSStateType> {
//   return {
//     rememberedSlots: {},
//     operationLog: [],
//     writeReceipt: null,
//     writeIntent: null,
//     pendingWrite: null,
//     pendingIntents: [],
//     awaiting: null,
//     queryPaused: false,
//     askRounds: 0,
//     clarifyRounds: 0,
//     offTopicCount: 0,
//     frustratedCount: 0,
//     declineCount: 0,
//     helpGiven: [],
//   };
// }

// /** 提取最近 2 条 AI 回复作为"已说过的话"事实，防跨轮机械重复
//  * （跳过工具中间消息）。没有可提取的回复时返回空对象——调用方永远拿到 Record */
// function recentAiFacts(messages: BaseMessage[]): Record<string, string> {
//   const recent: string[] = [];
//   for (const m of [...messages].reverse()) {
//     if (m.getType() === "ai") {
//       const c = m.content;
//       if (typeof c === "string" && c.trim() !== "") {
//         recent.unshift(c.slice(0, 200));
//         if (recent.length >= 2) break;
//       }
//     }
//   }
//   return recent.length > 0
//     ? { "已经说过的话（不要重复，换一种说法或推进）": recent.join(" || ") }
//     : {};
// }

// /** 取用户最后一句话（处境卡的原料之一） */
// function lastHumanText(messages: BaseMessage[]): string {
//   const lastHuman = [...messages].reverse().find((m) => m.getType() === "human");
//   return typeof lastHuman?.content === "string" ? lastHuman.content.slice(0, 120) : "";
// }

// /** ★ 处境卡：不做话术选择，只把真实处境压缩成结构化事实。
//  * 程序管"发生了什么"，LLM 管"怎么接"。
//  * 查询追问和写流程追问共用——两边的处境结构是一样的 */
// function askSituationFacts(
//   state: CSStateType,
//   opts?: { goal?: string; missing?: string[] }
// ): Record<string, string> {
//   const asked = state.askRounds + 1; // 本轮追问后的次数
//   return {
//     用户要办的事: opts?.goal ?? state.turn?.summary ?? "未知",
//     还缺什么: opts?.missing?.join("、") ?? "有效订单号（ORD-加6位数字，如 ORD-123456）",
//     已经追问次数: `${asked} 次`,
//     已经给过的帮助: state.helpGiven.length ? state.helpGiven.join("、") : "还没给过任何自助路径",
//     用户上一句话: lastHumanText(state.messages),
//     可用自助路径: "购物平台'我的订单'页面可以看到订单号；下单成功短信里也有",
//     本轮策略:
//       asked <= 1
//         ? "首次追问：自然地请用户提供，不堆砌格式说明"
//         : asked === 2
//           ? "第二次：先结合'用户上一句话'回应，再要信息；若'已经给过的帮助'里没有自助路径，这次给出"
//           : "多次未果：用户可能真没有单号。停止催促、禁止复读格式提醒；确认自助路径已给全；明确告诉用户找到单号后随时发来即可继续办理（办理通道保持着）。如果用户上一句表达了'稍后再弄/去找找'，顺着收尾，不要再追问",
//   };
// }

// /** ★ L3：facts 统一入口——任何 compose 的会话级事实从这里出。
//  * 事实清单不是话术：LLM 负责怎么说，程序负责说什么是对的。
//  * 新代码必须走这里；存量节点里的手写 facts 逐步迁移 */
// function sessionFacts(
//   state: CSStateType,
//   extra?: Record<string, string>
// ): Record<string, string> {
//   return {
//     ...(state.operationLog?.length
//       ? {
//           操作记录: state.operationLog
//             .map(
//               (r) =>
//                 `${r.summary}：${r.status}（受理号 ${r.receiptId}${r.orderId ? `，订单 ${r.orderId}` : ""}）`
//             )
//             .join("；"),
//         }
//       : {}),
//     ...extra,
//   };
// }

// /** 本轮给了新帮助就记账（记抽象标签，不存整句话） */
// function withHelpGiven(state: CSStateType): string[] {
//   const given = [...state.helpGiven];
//   if (state.askRounds >= 1 && !given.includes("自助路径")) given.push("自助路径");
//   return given;
// }

// export function createNodes(brain: BrainDeps) {
//   // ── 节点 1：理解（把账本一起交给大脑） ──
//   async function understand(state: CSStateType): Promise<Partial<CSStateType>> {
//     const turn = await brain.understand(state.messages, {
//       awaiting: state.awaiting,
//       queryPaused: state.queryPaused,
//       clarifyRounds: state.clarifyRounds,
//       offTopicCount: state.offTopicCount,
//       frustratedCount: state.frustratedCount,
//       declineCount: state.declineCount,
//       missingSlots: state.awaiting === "slot" ? state.writeIntent?.missing ?? [] : undefined,
//     });
//     return {
//       turn,
//       // ★ L4：槽记忆合并——本轮候选覆盖旧值（最近优先）
//       rememberedSlots: { ...(state.rememberedSlots ?? {}), ...(turn.slotCandidates ?? {}) },
//     };
//   }

//   // ── 节点 2：决策（纯程序：路由 + 记账） ──
//   // function decide(state: CSStateType): Partial<CSStateType> {
//   //   const turn = state.turn!;
//   //   const has = (i: string) => turn.intents.includes(i as never);
//   //   const awaiting = state.awaiting === "order_id";
//   //   // ★ 写操作确认门：只有"正在等确认 + 有待执行操作"时，confirm_write 才有意义
//   //   const writeConfirmPending = state.awaiting === "write_confirm" && !!state.pendingWrite;
//   //   const lastHuman = [...state.messages]
//   //     .reverse()
//   //     .find((m) => m.getType() === "human");
//   //   const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
//   //   const hasValidOrderId = ORDER_EXTRACT_REGEX.test(lastText);
//   //   const candidates = state.turn?.slotCandidates ?? {};
//   //   const hasCandidates = Object.keys(candidates).length > 0;
//   //   // ★ C：程序侧识别"裸确认"——不依赖 understand 是否产出 confirm_write
//   //   // （awaiting=order_id 时 understand 的系统状态描述不提确认，LLM 可能不产 confirm_write）
//   //   const bareConfirm = /^\s*(好的?|嗯|行)?\s*(确认|确定|可以|没问题)[吧哦的]?[。！!～~]*\s*$/.test(lastText);
//   //   let action: ActionType;
//   //   if (has("cancel")) action = "cancel";
//   //   else if (has("handoff")) action = "handoff";
//   //   else if (writeConfirmPending && has("confirm_write")) action = "execute_write"; // ★ 闸2：确认才执行
//   //   else if (has("confirm_write")) action = "execute_write";
//   //   // ★ C：补槽阶段说"确认"——确认门还没开：接住并重申还缺什么，不落 clarify
//   //   else if (
//   //     (state.awaiting === "order_id" || state.awaiting === "slot") &&
//   //     state.writeIntent &&
//   //     (has("confirm_write") || bareConfirm)
//   //   ) {
//   //     action = "ask_slot";
//   //   } else if (has("write_request")) action = "write_confirm";
//   //   else if (state.awaiting === "order_id" && state.writeIntent && hasValidOrderId) action = "fill_slot"; // ★ 不再重规划
//   //   else if (state.awaiting === "slot" && (hasCandidates || hasValidOrderId)) action = "fill_slot";
//   //   else if (state.awaiting === "slot") action = "ask_slot";
//   //   else if (has("needs_tools")) action = "use_tools";
//   //   else if (hasValidOrderId) action = "query_order";
//   //   else if (has("provide_order_id")) action = "query_order";
//   //   else if (has("capabilities")) action = "introduce_capabilities";
//   //   else if (has("unsupported")) action = "honest_decline";
//   //   else if (has("product_recommend")) action = "recommend_product";
//   //   else if (has("scenario_match")) action = "scenario_match";
//   //   else if (has("hesitant")) action = "activate_intent";
//   //   else if (has("worry")) action = "reassure";
//   //   else if (has("churn_risk")) action = "retain";
//   //   else if (has("frustrated")) action = "apologize";
//   //   else if (has("account_recovery")) action = "account_recovery"; // ★ 放 order_help 前（更具体的赢）
//   //   // ★ L4：用户问"那个订单怎么样了"——本轮没给单号，但会话内出现过单号 → 直接查。
//   //   // 红线：只兜查询路由，写路径永远不走槽记忆喂单
//   //   else if (
//   //     (has("query_order") || has("continue_order")) &&
//   //     !awaiting &&
//   //     typeof state.rememberedSlots?.orderId === "string"
//   //   ) {
//   //     action = "query_order";
//   //   } else if (has("query_order") || has("continue_order")) {
//   //     action = awaiting ? "help_order" : "ask_order";
//   //   } else if (has("order_help")) action = "help_order";
//   //   else if (has("new_question")) action = "answer_new";
//   //   else if (has("greeting")) action = "chat";
//   //   else action = "clarify";
//   //   return {
//   //     action,
//   //     clarifyRounds: action === "clarify" ? state.clarifyRounds : 0,
//   //     offTopicCount: action === "answer_new" ? state.offTopicCount : 0,
//   //     frustratedCount: action === "apologize" ? state.frustratedCount : 0,
//   //     declineCount: action === "honest_decline" ? state.declineCount : 0,
//   //   };
//   // }

//   // ── 节点 2：决策（纯程序：路由 + 记账） ──
//   function decide(state: CSStateType): Partial<CSStateType> {
//     const turn = state.turn!;
//     const has = (i: string) => turn.intents.includes(i as never);
//     const awaiting = state.awaiting === "order_id"; // 是否处于"等订单号"的查询追问态
//     // ★ 写操作确认门：只有"正在等确认 + 有待执行操作"时，confirm_write 才有意义
//     const writeConfirmPending = state.awaiting === "write_confirm" && !!state.pendingWrite;
//     const lastHuman = [...state.messages]
//       .reverse()
//       .find((m) => m.getType() === "human");
//     const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
//     const hasValidOrderId = ORDER_EXTRACT_REGEX.test(lastText);
//     const candidates = state.turn?.slotCandidates ?? {};
//     const hasCandidates = Object.keys(candidates).length > 0;
//     // ★ C：程序侧识别"裸确认"——不依赖 understand 是否产出 confirm_write
//     // （awaiting=order_id 时 understand 的系统状态描述不提确认，LLM 可能不产 confirm_write）
//     const bareConfirm = /^\s*(好的?|嗯|行)?\s*(确认|确定|可以|没问题)[吧哦的]?[。！!～~]*\s*$/.test(lastText);

//     let action: ActionType;
//     if (has("cancel")) action = "cancel";
//     else if (has("handoff")) action = "handoff";
//     // ── confirm_write 三分支：顺序即优先级，缺一不可 ──
//     // ① 真·确认门：门开着（awaiting=write_confirm + 有 pendingWrite）→ 闸2 执行
//     else if (writeConfirmPending && has("confirm_write")) action = "execute_write";
//     // ② 补槽/等单号阶段的"确认"：确认门还没开——接住并重申还缺什么，
//     //    ★ 保住 writeIntent，绝不落 execute_write 的 no_pending 分支（那会清空写意图）
//     else if (
//       (state.awaiting === "order_id" || state.awaiting === "slot") &&
//       state.writeIntent &&
//       (has("confirm_write") || bareConfirm)
//     ) {
//       action = "ask_slot";
//     }
//     // ③ 空确认兜底：以上合法确认场景都不命中、无任何等待流程时的裸"确认"——
//     //    ★ 必须排最后。走 executeWrite 现成的 no_pending 分支：
//     //    诚实回复"当前没有待确认的操作" + audit write_rejected，
//     //    而不是掉进 clarify 让 LLM 编"处理失败"的故事（retain 陷阱的修 2）
//     else if (has("confirm_write")) action = "execute_write";
//     // ── 写请求与槽位流程 ──
//     else if (has("write_request")) action = "write_confirm";
//     else if (state.awaiting === "order_id" && state.writeIntent && hasValidOrderId)
//       action = "fill_slot"; // ★ 不再重规划
//     else if (state.awaiting === "slot" && (hasCandidates || hasValidOrderId))
//       action = "fill_slot";
//     else if (state.awaiting === "slot") action = "ask_slot";
//     // ── 读工具与查询 ──
//     else if (has("needs_tools")) action = "use_tools";
//     else if (hasValidOrderId) action = "query_order";
//     else if (has("provide_order_id")) action = "query_order";
//     // ── 能力与拒答 ──
//     else if (has("capabilities")) action = "introduce_capabilities";
//     else if (has("unsupported")) action = "honest_decline";
//     // ── 售前/售中/挽留 ──
//     else if (has("product_recommend")) action = "recommend_product";
//     else if (has("scenario_match")) action = "scenario_match";
//     else if (has("hesitant")) action = "activate_intent";
//     else if (has("worry")) action = "reassure";
//     else if (has("churn_risk")) action = "retain"; // ★ 排 frustrated 前：共现时挽留赢
//     else if (has("frustrated")) action = "apologize";
//     else if (has("account_recovery")) action = "account_recovery"; // ★ 放 order_help 前（更具体的赢）
//     // ── 订单查询家族 ──
//     // ★ L4：用户问"那个订单怎么样了"——本轮没给单号，但会话内出现过单号 → 直接查。
//     // 红线：只兜查询路由，写路径永远不走槽记忆喂单
//     else if (
//       (has("query_order") || has("continue_order")) &&
//       !awaiting &&
//       typeof state.rememberedSlots?.orderId === "string"
//     ) {
//       action = "query_order";
//     } else if (has("query_order") || has("continue_order")) {
//       action = awaiting ? "help_order" : "ask_order";
//     } else if (has("order_help")) action = "help_order";
//     else if (has("new_question")) action = "answer_new";
//     else if (has("greeting")) action = "chat";
//     else action = "clarify";

//     return {
//       action,
//       clarifyRounds: action === "clarify" ? state.clarifyRounds : 0,
//       offTopicCount: action === "answer_new" ? state.offTopicCount : 0,
//       frustratedCount: action === "apologize" ? state.frustratedCount : 0,
//       declineCount: action === "honest_decline" ? state.declineCount : 0,
//     };
//   }


//   // ── 行为节点 ──
//   async function askOrder(state: CSStateType): Promise<Partial<CSStateType>> {
//     const given = withHelpGiven(state);
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       `根据"处境卡"接住用户上一句话：该等就等、该给路径就给路径。
// 红线：本轮系统没有执行任何订单查询，禁止描述、引用或暗示任何查询结果或订单状态。`,
//       askSituationFacts(state, { goal: state.turn?.summary })
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: "order_id",
//       queryPaused: false,
//       askRounds: state.askRounds + 1,
//       helpGiven: given,
//     };
//   }

//   async function helpOrder(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       `用户在订单号上遇到困难（用户原话大意：${state.turn?.summary}）。给出查找指引，并温和询问是否还需要继续查询。`,
//       {
//         查找指引: "购物平台'我的订单'页面、下单成功短信",
//         ...recentAiFacts(state.messages),
//       }
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: "order_id",
//       askRounds: state.askRounds,
//       helpGiven: [...state.helpGiven, "查找指引"],
//     };
//   }

//   async function queryOrder(state: CSStateType): Promise<Partial<CSStateType>> {
//     const turn = state.turn!;
//     const lastHuman = [...state.messages]
//       .reverse()
//       .find((m) => m.getType() === "human");
//     const text = typeof lastHuman?.content === "string" ? lastHuman.content : "";
//     let orderId =
//       ORDER_EXTRACT_REGEX.exec(text)?.[0] ??
//       (turn.orderIdCandidate && ORDER_FORMAT_REGEX.test(turn.orderIdCandidate)
//         ? turn.orderIdCandidate
//         : null);
//     // ★ L4：本轮完全没提单号时，用会话内最近一次的单号兜底。
//     // 注意：用户本轮给了但格式不对（orderIdCandidate 存在）→ 仍走格式提示，不偷换记忆单号
//     let orderFromMemory = false;
//     if (!orderId && !turn.orderIdCandidate && typeof state.rememberedSlots?.orderId === "string") {
//       orderId = state.rememberedSlots.orderId;
//       orderFromMemory = true;
//     }
//     if (!orderId) {
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         `用户似乎提供了订单号但格式不对（原文：${turn.orderIdCandidate ?? "无"}）。告知需要完整订单号（ORD- 加 6 位数字），请核对后重新发送。`,
//         {}
//       );
//       return {
//         messages: [new AIMessage(reply)],
//         awaiting: state.awaiting,
//       };
//     }
//     const result = await brain.findOrder(orderId);
//     // ★ 修复：订单号用上面提取的 orderId（一定存在），不碰 result.orderId——
//     // not_found/forbidden/error 分支上没有这个字段，旧代码其实一直在静默取 undefined
//     const facts: Record<string, string> = { 订单号: orderId };
//     if (orderFromMemory) facts["订单号来源"] = "会话内用户最近一次提供的订单号（本轮未指明，按最近一次查询）";
//     let instruction: string;
//     switch (result.status) {
//       case "found":
//         // 这一支里 TS 已收窄为 found 类型，orderStatus/updatedAt 访问是安全的
//         facts["订单状态"] = result.orderStatus;
//         facts["更新时间"] = result.updatedAt;
//         instruction = "告知用户订单查询结果。只陈述给出的状态和时间，不要推测后续物流节点或送达时间。";
//         break;
//       case "not_found":
//         instruction = "告知未找到该订单，请用户核对订单号是否正确。不要猜测原因。";
//         break;
//       case "forbidden":
//         instruction =
//           result.reason === "not_owned"
//             ? "告知用户：该订单存在，但不在当前登录的账号下，系统无权展示其信息。建议核对该订单是否为本人订单、或检查当前登录的账号。不要透露订单任何信息，不要说'系统权限受限'。"
//             : "告知用户：订单系统当前查询权限受限，建议稍后重试。不要透露订单任何信息，不要编造订单状态。";
//         break;
//       case "error":
//         instruction = "告知订单系统暂时不可用，请稍后重试。不要编造订单状态。";
//         break;
//     }
//     const reply = await brain.compose(dialogue(state.messages), instruction, facts);
//     return {
//       messages: [new AIMessage(reply)],
//       orderResult: result,
//       awaiting: null,
//       queryPaused: false,
//       askRounds: 0,
//       pendingWrite: null, // ★ 换单查询意味着放弃当前写确认
//       writeIntent: null,
//       pendingIntents: [], // ★ 不变量2：换单查询清队列
//       helpGiven: [], // ★ 台阶清零重来
//     };
//   }

//   async function answerNew(state: CSStateType): Promise<Partial<CSStateType>> {
//     const wasWaiting = state.awaiting !== null;
//     const count = wasWaiting ? state.offTopicCount + 1 : 0;
//     let instruction: string;
//     if (!wasWaiting) {
//       instruction =
//         "回应用户的新问题。不知道或做不到的事如实说明，不承诺时效、赔付、退货资格等无法确认的事。";
//     } else if (count <= CONFIG.maxPullBack) {
//       instruction =
//         "用户换了话题，先回答/回应新问题（不知道就如实说），最后用一句话提醒还有待确认的操作或查询。";
//     } else {
//       instruction =
//         "用户已连续多次换话题。只回应新问题，不要再主动提之前的操作；语气自然，不表现出不耐烦。";
//     }
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       instruction,
//       recentAiFacts(state.messages)
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: wasWaiting ? state.awaiting : null,
//       queryPaused: wasWaiting,
//       offTopicCount: count,
//     };
//   }

//   async function resumeOrder(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       "用户表示继续查询订单。请用户提供订单号。",
//       {}
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: "order_id",
//       queryPaused: false,
//     };
//   }

//   /** 取消：清空一切等待态（含待确认写操作和队列） */
//   async function cancel(state: CSStateType): Promise<Partial<CSStateType>> {
//     const hasFlow = state.awaiting !== null || state.queryPaused;
//     const cancelingWrite = state.awaiting === "write_confirm";
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       cancelingWrite
//         ? "用户取消了待确认的操作。简短确认已取消、没有执行任何操作；欢迎随时再来。"
//         : hasFlow
//           ? "用户取消了查询。简短确认已停止，欢迎随时再来。不要追问任何信息。"
//           : "用户在告别或表示不想继续对话。简短友好地道别，不追问、不推销任何功能。",
//       {}
//     );
//     audit(cancelingWrite ? "write_cancelled" : "flow_cancelled", {
//       pendingId: state.pendingWrite?.id ?? null,
//     });
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: null,
//       queryPaused: false,
//       askRounds: 0,
//       pendingWrite: null,
//       writeIntent: null,
//       pendingIntents: [], // ★ 不变量2：取消清队列
//       helpGiven: [],
//     };
//   }

//   async function handoff(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       "用户希望转人工。诚实说明：人工服务尚未接入，当前无法转接；表达歉意，说明可继续尝试自助服务。禁止说'正在为您转接'。",
//       {}
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: null,
//       queryPaused: false,
//       pendingWrite: null,
//       pendingIntents: [], // ★ 不变量2：转人工清队列
//     };
//   }

//   async function chat(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       "回应用户的寒暄，简短友好，可顺势询问需要什么帮助。",
//       recentAiFacts(state.messages)
//     );
//     return { messages: [new AIMessage(reply)] };
//   }

//   async function clarify(state: CSStateType): Promise<Partial<CSStateType>> {
//     const rounds = state.clarifyRounds + 1;
//     // ★ 兜底分支红线：本轮什么都没执行（本轮实测：LLM 把"需要"脑补成"收到确认，将提交退货"）
//     const guard = " 红线：本轮没有执行任何操作，禁止声称收到确认，禁止承诺办理或提交任何操作。";
//     let instruction: string;
//     if (rounds === 1)
//       instruction = "没能理解用户的意思。友好地请用户具体说明需求（如查订单、咨询问题）。" + guard;
//     else if (rounds === 2)
//       instruction =
//         "再次没能理解用户。这次不要笼统追问，改为列出选项：'您可以：1) 发送订单号查询订单状态；2) 描述您遇到的售后问题'。" + guard;
//     else
//       instruction =
//         "多次未能理解用户。停止追问，礼貌说明暂时无法定位需求，欢迎用户稍后换种说法再来，不再输出新的问题。" + guard;
//     // ★ L3：clarify 走 sessionFacts——操作账本随行，用户问"我刚才的退货提交了吗"时 LLM 有事实可依
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       instruction,
//       sessionFacts(state, recentAiFacts(state.messages))
//     );
//     return { messages: [new AIMessage(reply)], clarifyRounds: rounds };
//   }

//   // async function honestDecline(state: CSStateType): Promise<Partial<CSStateType>> {
//   //   const n = state.declineCount + 1;
//   //   const instruction =
//   //     n >= CONFIG.maxDecline
//   //       ? `用户再次请求系统做不到的事（大意：${state.turn?.summary}）。简短说明办不到即可，不要再推销订单查询功能。`
//   //       : `用户请求的事超出系统能力（大意：${state.turn?.summary}）。诚实说明办不到，不找借口、不假装可以；然后给出系统实际能提供的帮助（如提供订单号查询状态）。`;
//   //   const reply = await brain.compose(dialogue(state.messages), instruction, {
//   //     系统能力: "根据订单号查询订单状态/物流轨迹；查询退换货政策；提交退货申请、修改收货地址（需确认后执行）；一般咨询解答（不承诺时效、赔付、退货资格）",
//   //   });
//   //   return { messages: [new AIMessage(reply)], declineCount: n };
//   // }

//     /** ★ 诚实拒绝的延伸路径——按拒绝类型分组的事实清单。
//    * LLM 按用户实际诉求挑对应组引用，禁用无关组。
//    * ★ 维护纪律：能力边界移动时（新功能上线/下线）必须同步这里——
//    * 和 CAPABILITIES 正负例是同一次改动的三个动作之一 */
//   const DECLINE_PATHS: Record<string, string> = {
//     "资金/扣款":
//       "退款进度：在支付渠道（支付宝/微信等）账单详情查看；" +
//       "扣款争议：本系统可为您登记投诉（说'我要投诉'即可），钱款退回争议请同时联系支付渠道申诉",
//     投诉:
//       "本系统可为您登记投诉（直接说'我要投诉'并说明情况即可，登记后按平台流程处理）；" +
//       "也可走平台APP'我的订单-投诉与建议'入口",
//     退款办理:
//       "退货可在本系统办理：提供订单号后说'我要退货'，系统确认后提交申请；" +
//       "退款进度需在支付渠道查看",
//     人工服务:
//       "人工客服通道尚未接入，请通过平台APP'联系客服'入口",
//     查询类: "本系统可凭订单号查询订单状态和物流轨迹（不含支付/扣款信息）",
//   };

//   async function honestDecline(state: CSStateType): Promise<Partial<CSStateType>> {
//     const n = state.declineCount + 1;
//     const instruction =
//       n >= CONFIG.maxDecline
//         ? `用户再次请求系统做不到的事（大意：${state.turn?.summary}）。简短说明办不到即可，不要再推销订单查询功能。
//   ★ 红线：涉及退款/核实的，禁止承诺系统会核实、处理或跟进；只陈述"延伸路径"里有的事实，不要编造入口。`
//         : `用户请求的事超出系统能力（大意：${state.turn?.summary}）。诚实说明办不到，不找借口、不假装可以。
//   ★ 必须给出现实可行的自助路径：只引用"延伸路径"中与用户诉求对应的那一组，不相关的组不要提。
//   ★ 红线：订单查询只返回订单状态和物流轨迹，不含任何支付/扣款信息——禁止暗示查询能发现扣款异常或解决扣款纠纷；
//   涉及退款/核实的，禁止承诺系统会核实、处理或跟进。`;
//     const reply = await brain.compose(dialogue(state.messages), instruction, {
//       // 不再手写"系统能力"——compose factBlock 已带全量 CAPABILITIES
//       延伸路径: Object.entries(DECLINE_PATHS)
//         .map(([k, v]) => `【${k}】${v}`)
//         .join("\n"),
//       ...recentAiFacts(state.messages),
//     });
//     return { messages: [new AIMessage(reply)], declineCount: n };
//   }


//   async function apologize(state: CSStateType): Promise<Partial<CSStateType>> {
//     const n = state.frustratedCount + 1;
//     const instruction =
//       n >= CONFIG.maxFrustrated
//         ? "用户已连续多次表达不满。停止解释、不再推销任何功能，用一两句话礼貌收尾。"
//         : "用户对服务表达了不满。不辩解、不还嘴、不过度道歉；简短承认能力有限，说明只能根据订单号被动查询当前状态。禁止说'帮您盯着''有更新通知您'等暗示主动跟踪或推送的话。";
//     const reply = await brain.compose(dialogue(state.messages), instruction, {});
//     return { messages: [new AIMessage(reply)], frustratedCount: n };
//   }

//   async function introduceCapabilities(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       "用户询问你能做什么。基于以下能力清单如实介绍，不要夸大。",
//       {}
//     );
//     return { messages: [new AIMessage(reply)] };
//   }

//   /** ★ 账号找回：understand 判 account_recovery 时走这里（不能依赖"先登录"） */
//   async function accountRecovery(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       "用户忘记/找不回登录账号。如实告知：账号找回不在本系统可代办范围内，给出现实可行的自助路径，不要编造系统功能。注意：指引不能依赖'先登录'（用户正登不上）。",
//       {
//         系统能力: "可查：订单状态、物流（需订单号）；可代办：退单申请、修改地址。不包含账号查询/找回",
//         账号找回路径:
//           "通过平台 APP/网站的登录页'忘记密码'，用绑定的手机号或邮箱找回；若绑定信息也丢失，需通过平台官方人工客服申诉（本系统人工通道尚未接入）",
//       }
//     );
//     return { messages: [new AIMessage(reply)], awaiting: null, action: "account_recovery" };
//   }

//   /** 读工具通道（loop 收在节点内部；不写 orderResult） */
//   async function useTools(state: CSStateType): Promise<Partial<CSStateType>> {
//     const newMsgs = await brain.agentLoop(state.messages, ALL_READ_TOOLS); // ★ 只传读注册表
//     return {
//       messages: newMsgs,
//       awaiting: null,
//       queryPaused: false,
//       askRounds: 0,
//       pendingWrite: null,
//       pendingIntents: [], // ★ 不变量2：换读工具清队列
//       helpGiven: [],
//     };
//   }

//   /** ★ 闸 1：写请求 → 规划 + 校验 + 请求确认。这个节点绝不执行写操作 */
//   async function writeConfirm(state: CSStateType): Promise<Partial<CSStateType>> {
//     const ctx: UnderstandContext = {
//       awaiting: state.awaiting,
//       queryPaused: state.queryPaused,
//       clarifyRounds: state.clarifyRounds,
//       offTopicCount: state.offTopicCount,
//       frustratedCount: state.frustratedCount,
//       declineCount: state.declineCount,
//     };
//     const plans = await brain.planWrite(dialogue(state.messages), ctx);
//     if (plans.length === 0) {
//       // 非写请求（原 plan 为 null 的分支，原样保留）
//       const given = withHelpGiven(state);
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         `根据"处境卡"回应用户：如果用户是想退单/改地址但订单号无效，说明提供有效订单号后即可办理。
// 红线：禁止声称执行了任何操作；系统能力以事实为准；本轮没有执行任何查询，禁止说'查不到'。`,
//         {
//           ...askSituationFacts(state),
//           系统能力:
//             "可代办：提交退货申请、修改收货地址（需有效订单号，用户确认后执行）；可查：订单状态、物流轨迹",
//         }
//       );
//       return {
//         messages: [new AIMessage(reply)],
//         action: "ask_order",
//         awaiting: "order_id",
//         askRounds: state.askRounds + 1,
//         helpGiven: given,
//       };
//     }
//     const [first, ...rest] = plans;
//     const tool = ALL_WRITE_TOOLS.find((t) => t.name === first.toolName);
//     if (!tool) {
//       // planWrite 已过滤幻觉工具名，双保险
//       audit("write_plan_rejected", { reason: "unknown_tool", toolName: first.toolName });
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         "用户请求的操作系统暂不支持。如实说明，不要声称已处理。",
//         {}
//       );
//       return {
//         messages: [new AIMessage(reply)],
//         awaiting: null,
//         pendingWrite: null,
//         pendingIntents: [],
//         helpGiven: [],
//       };
//     }
//     // ★ A：身份类参数程序侧回填（与 fillSlot 同一原则：orderId 不信 LLM 抽取）。
//     // P0-2 语义不变：只在槽为空时填——用户若为这个意图指定了别的单号，不覆盖
//     const lastHuman = [...state.messages].reverse().find((m) => m.getType() === "human");
//     const userText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
//     const extractedOrderId = ORDER_EXTRACT_REGEX.exec(userText)?.[0];
//     const firstArgs =
//       extractedOrderId && !first.args.orderId ? { ...first.args, orderId: extractedOrderId } : first.args;
//     // ★ 修B升级（L4）：队列项补槽来源 = 会话槽记忆 + 本轮候选（本轮优先，只填空槽 P0-2）
//     const slotCands = { ...(state.rememberedSlots ?? {}), ...(state.turn?.slotCandidates ?? {}) };
//     const restFilled = rest.map((p) => {
//       const t = ALL_WRITE_TOOLS.find((x) => x.name === p.toolName);
//       if (!t || Object.keys(slotCands).length === 0) return p;
//       return { ...p, args: fillMissingSlots(t, p.args, slotCands) }; // ★ P0-2：只填空槽
//     });
//     // ★ 修D：规划结果永久审计——下次再出"槽丢了"，看这行就知道是 LLM 没抽还是程序没传
//     audit("write_planned", {
//       first: { toolName: first.toolName, args: firstArgs },
//       queue: restFilled.map((p) => ({ toolName: p.toolName, args: p.args })),
//     });
//     const missing = missingSlots(tool, firstArgs);
//     if (missing.length === 0) {
//       // ★ 门开带队列返回；被预检/资格拒绝→自动推进（本轮实测的死信在这封死）
//       return await gateAndAdvance(state, { ...first, args: firstArgs }, restFilled);
//     }
//     // 缺槽 → 槽位等待态（只缺 orderId 时沿用 order_id 语义，向后兼容旧台阶）
//     const onlyOrderId = missing.length === 1 && missing[0] === "orderId";
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       `根据"处境卡"接住用户上一句话：请用户提供缺少的信息（${missing.join("、")}）。
// 红线：本轮没有执行任何查询或操作，禁止暗示结果；不要预承诺能办成。
// ★ 确认环节尚未开启——禁止请用户"回复确认"，确认请求只能由系统的确认环节发出；本轮只做一件事：要缺的信息。`,
//       {
//         ...askSituationFacts(state, { goal: first.summary, missing }),
//         写意图备忘: `已记下要办"${first.summary}"，信息补齐后进入确认环节`,
//       }
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       action: onlyOrderId ? ("ask_order" as const) : ("ask_slot" as const),
//       awaiting: onlyOrderId ? ("order_id" as const) : ("slot" as const),
//       pendingWrite: null,
//       writeIntent: { toolName: first.toolName, args: firstArgs, missing },
//       pendingIntents: restFilled, // ★ 修B：队列从现在就入库（已补槽版）
//       askRounds: state.askRounds + 1,
//       helpGiven: withHelpGiven(state),
//     };
//   }

//   /** ★ 闸 2 + 可靠性：只在确认后执行；幂等键去重；回执写回 state */
//   async function executeWrite(state: CSStateType): Promise<Partial<CSStateType>> {
//     const pending = state.pendingWrite;
//     if (!pending || state.awaiting !== "write_confirm") {
//       audit("write_rejected", { reason: "no_pending" });
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         "用户说要确认，但当前没有待确认的操作。如实说明，不要执行任何操作。",
//         {}
//       );
//       return {
//         messages: [new AIMessage(reply)],
//         awaiting: null,
//         pendingWrite: null,
//         writeIntent: null,
//         pendingIntents: [],
//       };
//     }
//     const tool = ALL_WRITE_TOOLS.find((t) => t.name === pending.toolName);
//     if (!tool) {
//       audit("write_rejected", { reason: "unknown_tool", id: pending.id });
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         "待执行的操作已不可用。如实说明操作未执行，请用户重新描述需求。",
//         {}
//       );
//       return {
//         messages: [new AIMessage(reply)],
//         awaiting: null,
//         pendingWrite: null,
//         writeIntent: null,
//         pendingIntents: [],
//       };
//     }
//     // ★ 幂等执行：pending.id 全生命周期唯一；run 内的资格拒绝=最终结果（可缓存），基础设施异常=throw（不缓存）
//     const result = await executeWriteIdempotent(pending.id, () => tool.run(pending.args));
//     audit("write_executed", {
//       id: pending.id,
//       toolName: pending.toolName,
//       status: result.status,
//       receiptId: result.receiptId,
//       deduped: result.deduped,
//     });
//     const receipt = {
//       receiptId: result.receiptId,
//       toolName: pending.toolName,
//       status: result.status,
//       orderId: result.orderId,
//       finishedAt: result.finishedAt,
//       deduped: result.deduped,
//     };
//     // ★ 回执程序模板直出，不走 LLM（受理号是事实类内容）
//     const opLabel = (pending as { summary?: string }).summary ?? tool.description;
//     const receiptText =
//       result.status === "submitted"
//         ? `【操作回执】${opLabel}已提交，受理号：${result.receiptId}${result.detail ? `（${result.detail}）` : ""}。后续结果以审核/处理通知为准。`
//         : `【操作回执】${opLabel}未能提交：${result.detail ?? "系统限制"}`;
//     const prevOpResult =
//       result.status === "submitted"
//         ? `前一项操作（${opLabel}）已提交成功`
//         : `前一项操作（${opLabel}）未能提交`;
//     // ★ 队列推进走统一推进点（循环推进，中途被拒不再死信）
//     const adv =
//       (state.pendingIntents ?? []).length > 0
//         ? await advanceQueue(state, state.pendingIntents, pending.args, prevOpResult)
//         : ({
//             messages: [] as BaseMessage[],
//             awaiting: null,
//             writeIntent: null,
//             askRounds: 0,
//             helpGiven: [],
//             pendingIntents: [],
//           } as Partial<CSStateType>);
//     return {
//       messages: [new AIMessage(receiptText), ...(adv.messages ?? [])],
//       awaiting: adv.awaiting ?? null,
//       pendingWrite: adv.pendingWrite ?? null,
//       writeIntent: adv.writeIntent ?? null, // ★ 显式取值（修 Cannot find name：不能简写）
//       askRounds: adv.askRounds ?? 0,
//       helpGiven: adv.helpGiven ?? [],
//       pendingIntents: adv.pendingIntents ?? [],
//       writeReceipt: receipt,
//       operationLog: [...(state.operationLog ?? []), { ...receipt, summary: opLabel }], // ★ L2：账本落账
//     };
//   }

//   /** ★ 队列推进——全系统唯一消费 pendingIntents 的地方：
//    * 逐项发起各自的确认门/补槽，直到有一扇门打开或队列清空；绝不自动执行写操作 */
//   async function advanceQueue(
//     state: CSStateType,
//     queue: Array<{ toolName: string; args: Record<string, unknown>; summary: string }>,
//     sharedArgs: Record<string, unknown>,
//     firstNote: string
//   ): Promise<Partial<CSStateType>> {
//     const messages: BaseMessage[] = [];
//     let remaining = queue;
//     let note = firstNote;
//     while (remaining.length > 0) {
//       const [next, ...rest] = remaining;
//       const nextTool = ALL_WRITE_TOOLS.find((t) => t.name === next.toolName);
//       if (!nextTool) {
//         remaining = rest;
//         continue;
//       }
//       const nextArgs = propagateSharedSlots(sharedArgs, next.args); // ★ P0-3：只填空槽
//       const nextMissing = missingSlots(nextTool, nextArgs);
//       const r =
//         nextMissing.length > 0
//           ? await askSlotFor(state, nextTool.name, nextArgs, nextMissing)
//           : await beginWriteConfirmation(
//               state,
//               { toolName: next.toolName, args: nextArgs, summary: next.summary },
//               note
//             );
//       messages.push(...(r.messages ?? []));
//       if (r.awaiting === "write_confirm" || r.awaiting === "slot") {
//         return {
//           messages,
//           awaiting: r.awaiting,
//           pendingWrite: r.pendingWrite ?? null,
//           writeIntent: r.writeIntent ?? null,
//           askRounds: r.askRounds ?? 0,
//           helpGiven: r.helpGiven ?? [],
//           pendingIntents: rest,
//         };
//       }
//       // 被拒 → 继续推进下一项（三个意图时第二项也被拒，第三项不再死信）
//       note = `前一项操作（${next.summary}）无法办理`;
//       remaining = rest;
//     }
//     return {
//       messages,
//       awaiting: null,
//       pendingWrite: null,
//       writeIntent: null,
//       pendingIntents: [],
//     };
//   }

//   /** ★ 确认门统一入口：门开→带队列返回；被拒→自动推进。
//    * writeConfirm / fillSlot 都走这里，executeWrite 执行完直接调 advanceQueue */
//   async function gateAndAdvance(
//     state: CSStateType,
//     plan: { toolName: string; args: Record<string, unknown>; summary: string },
//     queue: Array<{ toolName: string; args: Record<string, unknown>; summary: string }>,
//     prevOpResult?: string
//   ): Promise<Partial<CSStateType>> {
//     const gate = await beginWriteConfirmation(state, plan, prevOpResult);
//     if (gate.awaiting === "write_confirm" || gate.awaiting === "slot")
//       return { ...gate, pendingIntents: queue };
//     const adv =
//       queue.length > 0
//         ? await advanceQueue(state, queue, plan.args, `前一项操作（${plan.summary}）无法办理`)
//         : ({
//             messages: [] as BaseMessage[],
//             awaiting: null,
//             writeIntent: null,
//             askRounds: 0,
//             helpGiven: [],
//             pendingIntents: [],
//           } as Partial<CSStateType>);
//     return { ...adv, messages: [...(gate.messages ?? []), ...(adv.messages ?? [])] };
//   }

//   async function beginWriteConfirmation(
//     state: CSStateType,
//     plan: { toolName: string; args: Record<string, unknown>; summary: string },
//     prevOpResult?: string // ★ 队列推进时由 executeWrite 传入，首项确认时为 undefined
//   ): Promise<Partial<CSStateType>> {
//     const tool = ALL_WRITE_TOOLS.find((t) => t.name === plan.toolName);
//     if (!tool) {
//       audit("write_plan_rejected", { reason: "unknown_tool", toolName: plan.toolName });
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         "用户请求的操作系统暂不支持。如实说明，不要声称已处理。",
//         {}
//       );
//       return {
//         messages: [new AIMessage(reply)],
//         awaiting: null,
//         pendingWrite: null,
//         writeIntent: null,
//         helpGiven: [],
//       };
//     }
//     const parsed = tool.schema.safeParse(plan.args);
//     if (!parsed.success) {
//       audit("write_plan_rejected", {
//         reason: "invalid_args",
//         toolName: plan.toolName,
//         issues: parsed.error.issues.map((i) => i.message),
//       });
//       const invalid = parsed.error.issues.map((i) => i.path.join("."));
//       return askSlotFor(state, plan.toolName, plan.args, invalid, true);
//     }
//     const args = parsed.data as Record<string, unknown>;
//     const argOrderId = args.orderId;
//     if (typeof argOrderId === "string") {
//       const pre = await brain.findOrder(argOrderId);
//       if (pre.status !== "found") {
//         audit("write_plan_rejected", { reason: `precheck_${pre.status}`, toolName: plan.toolName });
//         // ★ P0-5 话术分流：forbidden 不携带任何订单状态信息
//         const instruction =
//           (pre.status === "forbidden"
//             ? pre.reason === "not_owned"
//               ? "该订单不在当前登录的账号下，系统无权办理。如实告知，建议核对该订单是否为本人订单、或检查当前登录账号。不要透露订单任何信息。"
//               : "订单系统当前查询权限受限，暂时无法办理，建议稍后重试。不要编造订单状态。"
//             : pre.status === "not_found"
//               ? "未找到该订单，无法办理。请用户核对订单号后重新发送。不要猜测原因。"
//               : "订单系统暂时不可用，请稍后重试。不要编造任何订单信息。") +
//           " ★ 只说这一项操作无法办理：禁止替任何其他操作发起确认或预告处理结果。";
//         const reply = await brain.compose(dialogue(state.messages), instruction, { 订单号: argOrderId });
//         return {
//           messages: [new AIMessage(reply)],
//           awaiting: null,
//           pendingWrite: null,
//           writeIntent: null,
//           helpGiven: [],
//         };
//       }
//       const denied = ineligibleReason(plan.toolName, pre.orderStatus);
//       if (denied) {
//         audit("write_plan_rejected", {
//           reason: "status_ineligible",
//           toolName: plan.toolName,
//           orderStatus: pre.orderStatus,
//         });
//         // 用户本人的订单：诚实告知状态（这不是泄露，是服务）
//         // ★ 修：队列推进时 facts/指令携带"前一项操作结果"——
//         // 不知道这个信息，话术会把已成功的退货也说成"都无法办理"（剧本1实测的谎报）
//         const reply = await brain.compose(
//           dialogue(state.messages),
//           `${prevOpResult ? `★ 注意：${prevOpResult}——那是另一件事，禁止把它说成失败或与本次拒绝混为一谈。` : ""}用户要办理的操作，该订单当前状态无法办理。如实告知订单当前状态和无法办理的原因；可以说明等订单状态变化后再来办理，但不要承诺届时一定能办成。★ 只说这一项操作办不了：禁止提及、暗示用户本轮提到的其他请求，禁止替任何其他操作发起确认或预告处理结果。`,
//           {
//             订单号: argOrderId,
//             订单当前状态: pre.orderStatus,
//             无法办理的操作: plan.summary,
//             前一项操作结果: prevOpResult ?? "无", // ★
//           }
//         );
//         return {
//           messages: [new AIMessage(reply)],
//           awaiting: null,
//           pendingWrite: null,
//           writeIntent: null,
//           helpGiven: [],
//         };
//       }
//     }
//     const pending = {
//       id: randomUUID(), // ★ 幂等键在此诞生
//       toolName: tool.name,
//       args,
//       summary: plan.summary,
//       createdAt: new Date().toISOString(),
//     };
//     audit("write_pending", { id: pending.id, toolName: pending.toolName, args: pending.args });
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       `请用户确认写操作："${plan.summary}"。明确说明：回复"确认"后系统才会执行，回复"取消"则放弃。禁止声称已执行或已受理。
// ★ 只确认"操作内容"这一项——禁止提及、列举或暗示用户本轮提到的其他请求（队列中的其他操作会各自单独确认）。`,
//       { 操作内容: plan.summary }
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: "write_confirm",
//       pendingWrite: pending,
//       queryPaused: false,
//       askRounds: 0,
//       writeIntent: null,
//       helpGiven: [],
//     };
//   }

//   /** 槽位等待态的追问（复用处境卡+台阶）；invalid=true 时是"格式修正"而非"补缺" */
//   async function askSlotFor(
//     state: CSStateType,
//     toolName: string,
//     args: Record<string, unknown>,
//     missing: string[],
//     invalid = false
//   ): Promise<Partial<CSStateType>> {
//     const desc = ALL_WRITE_TOOLS.find((t) => t.name === toolName)?.description ?? "";
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       invalid
//         ? `用户提供的部分信息格式不正确（涉及：${missing.join("、")}）。说明需要的格式（如订单号是 ORD- 加 6 位数字），请核对后重新发送。红线：本轮没有执行任何操作，禁止暗示查询结果或已提交。`
//         : `根据"处境卡"接住用户上一句话：还差 ${missing.join("、")}，请用户补充。红线：本轮没有执行任何查询或操作，禁止暗示结果；不要预承诺能办成。
// ★ 确认环节尚未开启——禁止请用户"回复确认"，确认请求只能由系统的确认环节发出；本轮只做一件事：要缺的信息。`,
//       { ...askSituationFacts(state, { goal: `办理${desc}`, missing }) }
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       action: "ask_slot" as const,
//       awaiting: "slot" as const,
//       writeIntent: { toolName, args, missing },
//       askRounds: state.askRounds + 1,
//       helpGiven: withHelpGiven(state),
//     };
//   }

//   /** ★ 槽位填充：来源分层——orderId 走程序正则（不经 LLM），自由文本槽走 slotCandidates；
//    * 合并只填 missing（P0-2），齐了进同一道确认门 */
//   async function fillSlot(state: CSStateType): Promise<Partial<CSStateType>> {
//     const wi = state.writeIntent;
//     if (!wi) {
//       // 防御：槽位态丢失 → 回常规理解
//       const reply = await brain.compose(dialogue(state.messages), "请用户说明需要办理什么。", {});
//       return { messages: [new AIMessage(reply)], awaiting: null };
//     }
//     const tool = ALL_WRITE_TOOLS.find((t) => t.name === wi.toolName);
//     if (!tool) {
//       audit("write_plan_rejected", { reason: "unknown_tool", toolName: wi.toolName });
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         "要办理的操作已不可用。如实说明未执行任何操作，请用户重新描述需求。",
//         {}
//       );
//       return {
//         messages: [new AIMessage(reply)],
//         awaiting: null,
//         writeIntent: null,
//         pendingIntents: [],
//       };
//     }
//     const lastHuman = [...state.messages].reverse().find((m) => m.getType() === "human");
//     const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
//     const oid = ORDER_EXTRACT_REGEX.exec(lastText)?.[0];
//     const candidates: Record<string, unknown> = { ...(state.turn?.slotCandidates ?? {}) };
//     if (oid) candidates.orderId = oid; // 程序正则优先于 LLM 抽取
//     const args = fillMissingSlots(tool, wi.args, candidates); // ★ P0-2
//     const missing = missingSlots(tool, args);
//     if (missing.length > 0) return askSlotFor(state, wi.toolName, args, missing);
//     const parsed = tool.schema.safeParse(args);
//     if (!parsed.success)
//       return askSlotFor(state, wi.toolName, args, parsed.error.issues.map((i) => i.path.join(".")), true);
//     return gateAndAdvance(
//       state,
//       { toolName: wi.toolName, args, summary: `办理${tool.description}` },
//       state.pendingIntents ?? []
//     );
//   }

//   /** 槽位等待态下的再追问（台阶由 askRounds 驱动，处境卡自动升级话术） */
//   async function askSlot(state: CSStateType): Promise<Partial<CSStateType>> {
//     const wi = state.writeIntent;
//     if (!wi) {
//       const reply = await brain.compose(dialogue(state.messages), "请用户说明需要办理什么。", {});
//       return { messages: [new AIMessage(reply)], awaiting: null };
//     }
//     return askSlotFor(state, wi.toolName, wi.args, wi.missing);
//   }


//   // ── 售前：产品推荐 ──
//   async function recommendProduct(state: CSStateType): Promise<Partial<CSStateType>> {
//     const turn = state.turn!;
//     // rememberedSlots 也会保存写操作等非文本参数；推荐逻辑只消费文本槽位。
//     const rememberedTextSlots = Object.fromEntries(
//       Object.entries(state.rememberedSlots ?? {}).filter(
//         (entry): entry is [string, string] => typeof entry[1] === "string"
//       )
//     );
//     const cands: Record<string, string> = {
//       ...rememberedTextSlots,
//       ...(turn.slotCandidates ?? {}),
//     };
//     const keyword = cands.category ?? cands.keyword;
//     const scenario = cands.scenario;
//     const maxPrice = cands.budget_max ? Number(cands.budget_max.match(/\d+/)?.[0]) || undefined : undefined;

//     if (!keyword && !scenario && !maxPrice) {
//       // 零偏好：问偏好（复用处境卡）
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         `用户想买商品但没说需求。自然地问使用场景或预算（最多两个问题，不要审问式）。红线：禁止编造任何商品或价格。`,
//         askSituationFacts(state, { goal: "商品推荐", missing: ["使用场景或预算"] }),
//         { maxLength: 120 }
//       );
//       return { messages: [new AIMessage(reply)] };
//     }

//     const found = searchProducts({ keyword, scenario, maxPrice });
//     if (found.length === 0) {
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         `没有商品匹配用户需求（检索条件：关键词=${keyword ?? "无"}，场景=${scenario ?? "无"}，价格上限=${maxPrice ?? "无"}）。如实说暂无匹配，建议放宽条件或换个说法。红线：禁止编造商品。`,
//         {}
//       );
//       return { messages: [new AIMessage(reply)] };
//     }

//     const reply = await brain.compose(
//       dialogue(state.messages),
//       `基于"匹配商品"事实推荐：最多 3 件，每件一句话说明为什么适合用户需求，结尾问想详细了解哪件。
// 红线：只推荐事实中存在的商品、价格逐字引用；禁止承诺库存和发货时间；禁止编造折扣。`,
//       {
//         匹配商品: found.slice(0, 3).map((p) =>
//           `${p.name}（¥${p.price}）：${p.highlights.join("、")}；适用：${p.scenarios.join("、")}`).join("\n"),
//         用户预算: maxPrice ? `¥${maxPrice}` : "未说明",
//         用户场景: scenario ?? "未说明",
//       },
//       { maxLength: 300 }
//     );
//     return { messages: [new AIMessage(reply)] };
//   }

//   // ── 售前：场景讲解与匹配 ──
//   async function scenarioMatch(state: CSStateType): Promise<Partial<CSStateType>> {
//     const text = state.turn?.slotCandidates?.scenario ?? state.turn?.summary ?? "";
//     const matches = matchScenario(text);
//     if (matches.length === 0) {
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         `用户描述了使用场景但没有商品命中（大意：${text}）。如实说需要更具体的场景（什么时候用/解决什么不舒服），给一个描述示例。红线：禁止编造商品。`,
//         {}
//       );
//       return { messages: [new AIMessage(reply)] };
//     }
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       `围绕"用户场景"讲解："场景匹配商品"中每件产品如何对应用户场景里的痛点，最多 3 件，讲解要贴着场景说。
// 红线：商品与价格只来自事实；禁止承诺效果（如"保证不累"）和库存。`,
//       {
//         用户场景: text,
//         场景匹配商品: matches.slice(0, 3).map((p) =>
//           `${p.name}（¥${p.price}）：${p.highlights.join("、")}`).join("\n"),
//       },
//       { maxLength: 300 }
//     );
//     return { messages: [new AIMessage(reply)] };
//   }


//   // ── 售前：意向激活（购买犹豫处理） ──
//   // ★ 事实纪律：促销内容只从 PROMOTIONS 出。没有匹配的促销就如实说没有——
//   //   "编一个折扣留住用户"是本节点最大的事故形态
//   async function activateIntent(state: CSStateType): Promise<Partial<CSStateType>> {
//     const promos = currentPromotions();
//     const reply = await brain.compose(
//       dialogue(state.messages),
// //       `用户对购买犹豫或在意价格（大意：${state.turn?.summary}）。
// // 先真诚回应用户的具体犹豫点（不否定用户顾虑、不制造焦虑）；"当前促销"有内容则如实说明（最终价格与优惠以结算页为准）；和犹豫点对不上就如实说暂时没有合适的优惠。
// // 不硬推销，给用户决定空间，结尾可以留一个开放式问题。`,
//       `用户对购买犹豫或在意价格（大意：${state.turn?.summary}）。
// 先真诚回应用户的具体犹豫点（不否定用户顾虑、不制造焦虑）；"当前促销"有内容则如实逐条说明（最终价格与优惠以结算页为准）；和犹豫点对不上就如实说暂时没有合适的优惠。
// ★ 红线：只陈述"当前促销"事实的字面内容——禁止推断多项促销可以叠加使用，除非事实里明说。
// 不硬推销，给用户决定空间，结尾可以留一个开放式问题。`,
//       {
//         当前促销: promos.map((p) => `${p.title}：${p.rule}（有效期：${p.endsAt}）`).join("；"),
//         用户犹豫点: state.turn?.summary ?? "未知",
//         ...recentAiFacts(state.messages),
//       },
//       { maxLength: 150 }
//     );
//     return { messages: [new AIMessage(reply)] };
//   }

//   // ── 售中：忧虑排解 ──
//   // ★ 红线与售后对齐：禁止承诺到货时间/赔付结果——政策原文怎么说就怎么引用
//   async function reassure(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       `用户在购买前后担心质量、发货、尺寸等问题（大意：${state.turn?.summary}）。
// 针对用户的具体忧虑点逐条回应，引用政策事实原文；用户的担心政策里没覆盖到，就如实说无法确认，不要用模糊承诺安抚。
// 红线：禁止承诺具体到货时间或日期；禁止承诺赔付结果或金额；禁止承诺"肯定不会坏"类效果保证。`,
//       {
//         退换政策: SERVICE_POLICIES.returns,
//         质保政策: SERVICE_POLICIES.quality,
//         发货政策: SERVICE_POLICIES.shipping,
//         用户忧虑点: state.turn?.summary ?? "未知",
//         ...recentAiFacts(state.messages),
//       },
//       { maxLength: 200 }
//     );
//     return { messages: [new AIMessage(reply)] };
//   }

//     // ── 售后：流失挽留 ──
//   // ★ 红线与全系统对齐：券的金额/有效期是事实类内容——只从"关怀券"事实出，
//   //   禁止 LLM 自报额度；发放必须走确认门，禁止未经确认声称已发放
//   async function retain(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       `用户非常失望、可能流失（大意：${state.turn?.summary}）。
// 1) 不辩解、不过度道歉，简短真诚承认体验不佳；
// 2) 按"处理渠道"说明实际可走的解决路径；
// 3) 提出可以为其申请关怀券（按"关怀券"事实说）。
// ★ 红线：禁止请用户"回复确认"——确认环节尚未开启，确认请求只能由系统的确认环节发出。
// 本轮只做提议：用户表达愿意领券后（如"行吧/券给我/好的"），系统会另行发起正式确认。
// 禁止声称已发放或已受理。`,
//       {
//         处理渠道:
//           "未发货订单可在'我的订单'直接取消；已收货可提交退货申请，审核结果以通知为准",
//         关怀券: "10 元无门槛关怀券，有效期 7 天（需您同意，回复后进入系统确认流程）",
//         ...recentAiFacts(state.messages),
//       },
//       { maxLength: 200 }
//     );
//     return { messages: [new AIMessage(reply)] };
//   }



//   return {
//     understand,
//     decide,
//     askOrder,
//     helpOrder,
//     queryOrder,
//     answerNew,
//     resumeOrder,
//     cancel,
//     handoff,
//     chat,
//     clarify,
//     honestDecline,
//     apologize,
//     introduceCapabilities,
//     accountRecovery,
//     useTools,
//     writeConfirm,
//     executeWrite,
//     fillSlot,
//     askSlot,
//     recommendProduct,
//     scenarioMatch,
//     activateIntent,
//     reassure,
//     retain
//   };
// }




import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { randomUUID } from "node:crypto";
import { z } from "zod"; // ★ 新增：enumOptions 判 ZodEnum 用
import { CONFIG, ORDER_FORMAT_REGEX, ORDER_EXTRACT_REGEX } from "./config";
import { dialogue, type BrainDeps, type UnderstandContext } from "./brain";
import type { CSStateType, ActionType, DispatchSource, TurnUnderstandingType } from "./state";
import { executeWriteIdempotent } from "./write-repository";
import { audit } from "./audit";
import { ALL_READ_TOOLS, ALL_WRITE_TOOLS, ineligibleReason, type WriteTool } from "./tools"; // ★ 引入 WriteTool 类型
import { missingSlots, propagateSharedSlots, fillMissingSlots } from "./slots";
import { searchProducts, matchScenario, SERVICE_POLICIES } from "./products";
import { currentPromotions } from "./promotions";

/** ★ 不变量：会话重置出口（/new、handoff 后新会话）必须清全部上下文。
 * messages 不在这里清——它有追加 reducer，由入口侧用 removeMessages 处理 */
export function resetSessionContext(): Partial<CSStateType> {
  return {
    rememberedSlots: {},
    operationLog: [],
    writeReceipt: null,
    writeIntent: null,
    pendingWrite: null,
    pendingIntents: [],
    awaiting: null,
    queryPaused: false,
    askRounds: 0,
    clarifyRounds: 0,
    offTopicCount: 0,
    frustratedCount: 0,
    declineCount: 0,
    helpGiven: [],
  };
}

/** 提取最近 2 条 AI 回复作为"已说过的话"事实，防跨轮机械重复
 * （跳过工具中间消息）。没有可提取的回复时返回空对象——调用方永远拿到 Record */
function recentAiFacts(messages: BaseMessage[]): Record<string, string> {
  const recent: string[] = [];
  for (const m of [...messages].reverse()) {
    if (m.getType() === "ai") {
      const c = m.content;
      if (typeof c === "string" && c.trim() !== "") {
        recent.unshift(c.slice(0, 200));
        if (recent.length >= 2) break;
      }
    }
  }
  return recent.length > 0
    ? { "已经说过的话（不要重复，换一种说法或推进）": recent.join(" || ") }
    : {};
}

/** 取用户最后一句话（处境卡的原料之一） */
function lastHumanText(messages: BaseMessage[]): string {
  const lastHuman = [...messages].reverse().find((m) => m.getType() === "human");
  return typeof lastHuman?.content === "string" ? lastHuman.content.slice(0, 120) : "";
}

// ★ 补：槽位的人话名——LLM 拿到的是"订单号"而不是"orderId"。
// 生参数名直接进 instruction 会逼 LLM 自己翻译（"订单号，格式为 ORD-加6位数字……"的堆砌就是这么来的）
const SLOT_LABELS: Record<string, string> = {
  orderId: "订单号",
  category: "投诉分类",
  detail: "投诉内容（您遇到的问题）",
  reason: "原因",
  newAddress: "新地址",
};
const slotLabel = (key: string) => SLOT_LABELS[key] ?? key;

/** ★ 补：缺失字段若是枚举，把可选值作为事实给 LLM——
 * 防 LLM 自创选项（实测它编出了枚举里不存在的"扣款/费用问题"） */
function enumOptions(tool: WriteTool | undefined, missing: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!tool) return out;
  const shape = tool.schema.shape as Record<string, z.ZodTypeAny>;
  for (const key of missing) {
    if (shape[key] instanceof z.ZodEnum)
      out[`${slotLabel(key)}的可选值`] = (shape[key] as z.ZodEnum<any>).options.join("、");
  }
  return out;
}

/** ★ 处境卡：不做话术选择，只把真实处境压缩成结构化事实。
 * 程序管"发生了什么"，LLM 管"怎么接"。
 * 查询追问和写流程追问共用——两边的处境结构是一样的 */
function askSituationFacts(
  state: CSStateType,
  opts?: { goal?: string; missing?: string[] }
): Record<string, string> {
  const asked = state.askRounds + 1; // 本轮追问后的次数
  return {
    用户要办的事: opts?.goal ?? state.turn?.summary ?? "未知",
    还缺什么: opts?.missing?.join("、") ?? "有效订单号（ORD-加6位数字，如 ORD-123456）",
    已经追问次数: `${asked} 次`,
    已经给过的帮助: state.helpGiven.length ? state.helpGiven.join("、") : "还没给过任何自助路径",
    用户上一句话: lastHumanText(state.messages),
    可用自助路径: "购物平台'我的订单'页面可以看到订单号；下单成功短信里也有",
    本轮策略:
      asked <= 1
        ? "首次追问：自然地请用户提供，不堆砌格式说明"
        : asked === 2
        ? "第二次：先结合'用户上一句话'回应，再要信息；若'已经给过的帮助'里没有自助路径，这次给出"
        : "多次未果：用户可能真没有单号。停止催促、禁止复读格式提醒；确认自助路径已给全；明确告诉用户找到单号后随时发来即可继续办理（办理通道保持着）。如果用户上一句表达了'稍后再弄/去找找'，顺着收尾，不要再追问",
  };
}

/** ★ L3：facts 统一入口——任何 compose 的会话级事实从这里出。
 * 事实清单不是话术：LLM 负责怎么说，程序负责说什么是对的。
 * 新代码必须走这里；存量节点里的手写 facts 逐步迁移 */
function sessionFacts(
  state: CSStateType,
  extra?: Record<string, string>
): Record<string, string> {
  return {
    ...(state.operationLog?.length
      ? {
          操作记录: state.operationLog
            .map(
              (r) =>
                `${r.summary}：${r.status}（受理号 ${r.receiptId}${r.orderId ? `，订单 ${r.orderId}` : ""}）`
            )
            .join("；"),
        }
      : {}),
    ...extra,
  };
}

/** 本轮给了新帮助就记账（记抽象标签，不存整句话） */
function withHelpGiven(state: CSStateType): string[] {
  const given = [...state.helpGiven];
  if (state.askRounds >= 1 && !given.includes("自助路径")) given.push("自助路径");
  return given;
}

export function createNodes(brain: BrainDeps) {
  // ── 节点 1：理解（把账本一起交给大脑） ──
  // async function understand(state: CSStateType): Promise<Partial<CSStateType>> {
  //   const turn = await brain.understand(state.messages, {
  //     awaiting: state.awaiting,
  //     queryPaused: state.queryPaused,
  //     clarifyRounds: state.clarifyRounds,
  //     offTopicCount: state.offTopicCount,
  //     frustratedCount: state.frustratedCount,
  //     declineCount: state.declineCount,
  //     missingSlots: state.awaiting === "slot" ? state.writeIntent?.missing ?? [] : undefined,
  //   });
  //   return {
  //     turn,
  //     // ★ L4：槽记忆合并——本轮候选覆盖旧值（最近优先）
  //     rememberedSlots: { ...(state.rememberedSlots ?? {}), ...(turn.slotCandidates ?? {}) },
  //   };
  // }


    // ── 节点 1：理解（把账本一起交给大脑） ──
  async function understand(state: CSStateType): Promise<Partial<CSStateType>> {
    // ── ★ 规则快路径：正则命中 → 合成 turn，零 LLM 调用 ──
    // 仅处理能由本地状态和本轮原文确定的输入：
    //  a) 有回执且未等待补充时，含订单号的整句也要理解上下文。
    //     （写路径的单号永远来自程序正则，这里反而加固了该红线）
    //  b) 整句就是"确认/好的/可以" → 合成 confirm_write
    //     （门开时触发 execute_write；门没开时落到"空确认兜底"的 no_pending 诚实回复——两条路都和原来一致）
    // 取消词不走快路径（正则只匹配确认词）——取消走模型判断是安全方向
    const lastHuman = [...state.messages].reverse().find((m) => m.getType() === "human");
    const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
    const oidHit = ORDER_EXTRACT_REGEX.exec(lastText)?.[0];
    const bareHit =
      /^\s*(好的?|嗯|行)?\s*(确认|确定|可以|没问题)[吧哦的]?[。！!～~]*\s*$/.test(lastText);
    const directOrder = oidHit && (!state.writeReceipt || state.awaiting || ORDER_FORMAT_REGEX.test(lastText.trim()));
    if (directOrder || bareHit) {
      return {
        turn: {
          intents: bareHit
            ? (["confirm_write"] as TurnUnderstandingType["intents"])
            : ([] as TurnUnderstandingType["intents"]),
          orderIdCandidate: oidHit ?? undefined,
          summary: lastText,
          slotCandidates: oidHit ? { orderId: oidHit } : {},
        } as TurnUnderstandingType,
        rememberedSlots: oidHit
          ? { ...(state.rememberedSlots ?? {}), orderId: oidHit }
          : (state.rememberedSlots ?? {}),
      };
    }
    const turn = await brain.understand(state.messages, {
      writeReceipt: state.writeReceipt,
      awaiting: state.awaiting,
      queryPaused: state.queryPaused,
      clarifyRounds: state.clarifyRounds,
      offTopicCount: state.offTopicCount,
      frustratedCount: state.frustratedCount,
      declineCount: state.declineCount,
      missingSlots: state.awaiting === "slot" ? state.writeIntent?.missing ?? [] : undefined,
    });
    return {
      turn,
      // ★ L4：槽记忆合并——本轮候选覆盖旧值（最近优先）
      rememberedSlots: { ...(state.rememberedSlots ?? {}), ...(turn.slotCandidates ?? {}) },
    };
  }


  // ── 节点 2：决策（纯程序：路由 + 记账） ──
  // function decide(state: CSStateType): Partial<CSStateType> {
  //   const turn = state.turn!;
  //   const has = (i: string) => turn.intents.includes(i as never);
  //   const awaiting = state.awaiting === "order_id"; // 是否处于"等订单号"的查询追问态
  //   // ★ 写操作确认门：只有"正在等确认 + 有待执行操作"时，confirm_write 才有意义
  //   const writeConfirmPending = state.awaiting === "write_confirm" && !!state.pendingWrite;
  //   const lastHuman = [...state.messages].reverse().find((m) => m.getType() === "human");
  //   const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
  //   const hasValidOrderId = ORDER_EXTRACT_REGEX.test(lastText);
  //   const candidates = state.turn?.slotCandidates ?? {};
  //   const hasCandidates = Object.keys(candidates).length > 0;
  //   // ★ C：程序侧识别"裸确认"——不依赖 understand 是否产出 confirm_write
  //   // （awaiting=order_id 时 understand 的系统状态描述不提确认，LLM 可能不产 confirm_write）
  //   const bareConfirm =
  //     /^\s*(好的?|嗯|行)?\s*(确认|确定|可以|没问题)[吧哦的]?[。！!～~]*\s*$/.test(lastText);

  //   let action: ActionType;
  //   if (has("cancel")) action = "cancel";
  //   else if (has("handoff")) action = "handoff";
  //   // ── confirm_write 三分支：顺序即优先级，缺一不可 ──
  //   // ① 真·确认门：门开着（awaiting=write_confirm + 有 pendingWrite）→ 闸2 执行
  //   else if (writeConfirmPending && has("confirm_write")) action = "execute_write";
  //   // ② 补槽/等单号阶段的"确认"：确认门还没开——接住并重申还缺什么，
  //   // ★ 保住 writeIntent，绝不落 execute_write 的 no_pending 分支（那会清空写意图）
  //   else if (
  //     (state.awaiting === "order_id" || state.awaiting === "slot") &&
  //     state.writeIntent &&
  //     (has("confirm_write") || bareConfirm)
  //   ) {
  //     action = "ask_slot";
  //   }
  //   // ③ 空确认兜底：以上合法确认场景都不命中、无任何等待流程时的裸"确认"——
  //   // ★ 必须排最后。走 executeWrite 现成的 no_pending 分支：
  //   // 诚实回复"当前没有待确认的操作" + audit write_rejected，
  //   // 而不是掉进 clarify 让 LLM 编"处理失败"的故事（retain 陷阱的修 2）
  //   else if (has("confirm_write")) action = "execute_write";
  //   // ── 写请求与槽位流程 ──
  //   else if (has("write_request")) action = "write_confirm";
  //   else if (state.awaiting === "order_id" && state.writeIntent && hasValidOrderId)
  //     action = "fill_slot"; // ★ 不再重规划
  //   else if (state.awaiting === "slot" && (hasCandidates || hasValidOrderId))
  //     action = "fill_slot";
  //   else if (state.awaiting === "slot") action = "ask_slot";
  //   // ── 读工具与查询 ──
  //   else if (has("needs_tools")) action = "use_tools";
  //   else if (hasValidOrderId) action = "query_order";
  //   else if (has("provide_order_id")) action = "query_order";
  //   // ── 能力与拒答 ──
  //   else if (has("capabilities")) action = "introduce_capabilities";
  //   else if (has("unsupported")) action = "honest_decline";
  //   // ── 售前/售中/挽留 ──
  //   else if (has("product_recommend")) action = "recommend_product";
  //   else if (has("scenario_match")) action = "scenario_match";
  //   else if (has("hesitant")) action = "activate_intent";
  //   else if (has("worry")) action = "reassure";
  //   else if (has("churn_risk")) action = "retain"; // ★ 排 frustrated 前：共现时挽留赢
  //   else if (has("frustrated")) action = "apologize";
  //   else if (has("account_recovery")) action = "account_recovery"; // ★ 放 order_help 前（更具体的赢）
  //   // ── 订单查询家族 ──
  //   // ★ L4：用户问"那个订单怎么样了"——本轮没给单号，但会话内出现过单号 → 直接查。
  //   // 红线：只兜查询路由，写路径永远不走槽记忆喂单
  //   else if (
  //     (has("query_order") || has("continue_order")) &&
  //     !awaiting &&
  //     typeof state.rememberedSlots?.orderId === "string"
  //   ) {
  //     action = "query_order";
  //   } else if (has("query_order") || has("continue_order")) {
  //     action = awaiting ? "help_order" : "ask_order";
  //   } else if (has("order_help")) action = "help_order";
  //   else if (has("new_question")) action = "answer_new";
  //   else if (has("greeting")) action = "chat";
  //   else action = "clarify";

  //   return {
  //     action,
  //     clarifyRounds: action === "clarify" ? state.clarifyRounds : 0,
  //     offTopicCount: action === "answer_new" ? state.offTopicCount : 0,
  //     frustratedCount: action === "apologize" ? state.frustratedCount : 0,
  //     declineCount: action === "honest_decline" ? state.declineCount : 0,
  //   };
  // }

    // ── 节点 2：决策（纯程序：路由 + 记账） ──
  function decide(state: CSStateType): Partial<CSStateType> {
    const turn = state.turn!;
    const has = (i: string) => turn.intents.includes(i as never);
    // awaiting 只用于订单查询家族的判断（"等单号期间的查询"）；
    // 写流程等待态由下方合并分支统一处理，不再混用
    const awaiting = state.awaiting === "order_id"; // 是否处于"等订单号"的查询追问态
    // ★ 写操作确认门：只有"正在等确认 + 有待执行操作"时，confirm_write 才有意义
    const writeConfirmPending = state.awaiting === "write_confirm" && !!state.pendingWrite;
    const lastHuman = [...state.messages].reverse().find((m) => m.getType() === "human");
    const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
    const hasValidOrderId = ORDER_EXTRACT_REGEX.test(lastText);
    const candidates = state.turn?.slotCandidates ?? {};
    const hasCandidates = Object.keys(candidates).length > 0;
    // ★ C：程序侧识别"裸确认"——不依赖 understand 是否产出 confirm_write
    const bareConfirm =
      /^\s*(好的?|嗯|行)?\s*(确认|确定|可以|没问题)[吧哦的]?[。！!～~]*\s*$/.test(lastText);

    let action: ActionType;

    // ★ src 无默认值：漏标的分支会让 TS 编译报错（"使用前未赋值"），不许静默兜底。
    // 判别口诀：把 turn.intents 整个删掉这个分支还能路由吗？能 → state/rule；不能 → llm
    let src: DispatchSource;

    if (has("cancel")) { action = "cancel"; src = "llm"; }
    else if (has("handoff")) { action = "handoff"; src = "llm"; }
    // ── confirm_write 三分支：顺序即优先级，缺一不可 ──
    // ① 真·确认门：门开着（awaiting=write_confirm + 有 pendingWrite）→ 闸2 执行
    else if (writeConfirmPending && has("confirm_write")) { action = "execute_write"; src = "state"; }
    // ② 补槽/等单号阶段的"确认"：门还没开——接住并重申还缺什么。
    // ★ 保住 writeIntent，绝不落 execute_write 的 no_pending 分支（那会清空写意图）
    else if (
      (state.awaiting === "order_id" || state.awaiting === "slot") &&
      state.writeIntent &&
      (has("confirm_write") || bareConfirm)
    ) {
      action = "ask_slot";
      src = "state";
    }
    // ③ 空确认兜底：以上合法确认场景都不命中、无任何等待流程时的裸"确认"——
    // ★ 必须排在 confirm_write 系列最后。走 executeWrite 现成的 no_pending 分支：
    // 诚实回复"当前没有待确认的操作" + audit write_rejected
    else if (has("confirm_write")) { action = "execute_write"; src = "llm"; }
    // ── 写请求与槽位流程 ──
    // ★ 调序（修P2）：进行中的写流程优先于新的 write_request——
    // awaiting=slot/order_id 且有 writeIntent 时，"怎么投诉/我要投诉"这类话
    // 在既有意图上继续补槽，而不是每句话重新规划（多一次规划=多一次抽取漂移）。
    // 本分支合并并覆盖了旧版的四条分支（order_id+单号→fill_slot、slot+候选→fill_slot、
    // slot 裸态→ask_slot、以及它们前面的 write_request）。
    // 已知边界（暂由 cancel/new_question 兜底，不为它预加复杂度）：
    // 用户在补槽中途换成一个不同的写操作，仍会被并到旧槽位流程
    else if (
      (state.awaiting === "order_id" || state.awaiting === "slot") &&
      state.writeIntent
    ) {
      action = (hasCandidates || hasValidOrderId) ? "fill_slot" : "ask_slot";
      src = "state";
    }
    else if (has("write_request")) { action = "write_confirm"; src = "llm"; }
    else if (has("receipt_question")) { action = "answer_new"; src = "llm"; }
    // ── 读工具与查询 ──
    else if (has("needs_tools")) { action = "use_tools"; src = "llm"; }
    else if (hasValidOrderId) { action = "query_order"; src = "rule"; }
    else if (has("provide_order_id")) { action = "query_order"; src = "llm"; }
    // ── 能力与拒答 ──
    else if (has("capabilities")) { action = "introduce_capabilities"; src = "llm"; }
    else if (has("unsupported")) { action = "honest_decline"; src = "llm"; }
    // ── 售前/售中/挽留 ──
    else if (has("product_recommend")) { action = "recommend_product"; src = "llm"; }
    else if (has("scenario_match")) { action = "scenario_match"; src = "llm"; }
    else if (has("hesitant")) { action = "activate_intent"; src = "llm"; }
    else if (has("worry")) { action = "reassure"; src = "llm"; }
    else if (has("churn_risk")) { action = "retain"; src = "llm"; } // ★ 排 frustrated 前：共现时挽留赢
    else if (has("frustrated")) { action = "apologize"; src = "llm"; }
    else if (has("account_recovery")) { action = "account_recovery"; src = "llm"; } // ★ 放 order_help 前（更具体的赢）
    // ── 订单查询家族 ──
    // ★ L4：用户问"那个订单怎么样了"——本轮没给单号，但会话内出现过单号 → 直接查。
    // 红线：只兜查询路由，写路径永远不走槽记忆喂单
    else if (
      (has("query_order") || has("continue_order")) &&
      !awaiting &&
      typeof state.rememberedSlots?.orderId === "string"
    ) {
      action = "query_order";
      src = "state";
    } else if (has("query_order") || has("continue_order")) {
      action = awaiting ? "help_order" : "ask_order";
      src = "llm";
    } else if (has("order_help")) { action = "help_order"; src = "llm"; }
    else if (has("new_question")) { action = "answer_new"; src = "llm"; }
    else if (has("greeting")) { action = "chat"; src = "llm"; }
    else { action = "clarify"; src = "llm"; }

    return {
      action,
      dispatchSource: src, // ★ 新增：和 action 同分支赋值，禁止事后推断
      clarifyRounds: action === "clarify" ? state.clarifyRounds : 0,
      offTopicCount: action === "answer_new" ? state.offTopicCount : 0,
      frustratedCount: action === "apologize" ? state.frustratedCount : 0,
      declineCount: action === "honest_decline" ? state.declineCount : 0,
    };
  }


  // ── 行为节点 ──
  async function askOrder(state: CSStateType): Promise<Partial<CSStateType>> {
    const given = withHelpGiven(state);
    const reply = await brain.compose(
      dialogue(state.messages),
      `根据"处境卡"接住用户上一句话：该等就等、该给路径就给路径。
红线：本轮系统没有执行任何订单查询，禁止描述、引用或暗示任何查询结果或订单状态。`,
      askSituationFacts(state, { goal: state.turn?.summary })
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: "order_id",
      queryPaused: false,
      askRounds: state.askRounds + 1,
      helpGiven: given,
    };
  }

  async function helpOrder(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      `用户在订单号上遇到困难（用户原话大意：${state.turn?.summary}）。给出查找指引，并温和询问是否还需要继续查询。`,
      {
        查找指引: "购物平台'我的订单'页面、下单成功短信",
        ...recentAiFacts(state.messages),
      }
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: "order_id",
      askRounds: state.askRounds,
      helpGiven: [...state.helpGiven, "查找指引"],
    };
  }

  async function queryOrder(state: CSStateType): Promise<Partial<CSStateType>> {
    const turn = state.turn!;
    const lastHuman = [...state.messages].reverse().find((m) => m.getType() === "human");
    const text = typeof lastHuman?.content === "string" ? lastHuman.content : "";

    let orderId =
      ORDER_EXTRACT_REGEX.exec(text)?.[0] ??
      (turn.orderIdCandidate && ORDER_FORMAT_REGEX.test(turn.orderIdCandidate)
        ? turn.orderIdCandidate
        : null);

    // ★ L4：本轮完全没提单号时，用会话内最近一次的单号兜底。
    // 注意：用户本轮给了但格式不对（orderIdCandidate 存在）→ 仍走格式提示，不偷换记忆单号
    let orderFromMemory = false;
    if (!orderId && !turn.orderIdCandidate && typeof state.rememberedSlots?.orderId === "string") {
      orderId = state.rememberedSlots.orderId;
      orderFromMemory = true;
    }

    if (!orderId) {
      const reply = await brain.compose(
        dialogue(state.messages),
        `用户似乎提供了订单号但格式不对（原文：${turn.orderIdCandidate ?? "无"}）。告知需要完整订单号（ORD- 加 6 位数字），请核对后重新发送。`,
        {}
      );
      return { messages: [new AIMessage(reply)], awaiting: state.awaiting };
    }

    const result = await brain.findOrder(orderId);
    // ★ 订单号用上面提取的 orderId（一定存在），不碰 result.orderId——
    // not_found/forbidden/error 分支上没有这个字段
    const facts: Record<string, string> = { 订单号: orderId };
    if (orderFromMemory)
      facts["订单号来源"] = "会话内用户最近一次提供的订单号（本轮未指明，按最近一次查询）";

    let instruction: string;
    switch (result.status) {
      case "found":
        facts["订单状态"] = result.orderStatus;
        facts["更新时间"] = result.updatedAt;
        instruction = "告知用户订单查询结果。只陈述给出的状态和时间，不要推测后续物流节点或送达时间。";
        break;
      case "not_found":
        instruction = "告知未找到该订单，请用户核对订单号是否正确。不要猜测原因。";
        break;
      case "forbidden":
        instruction =
          result.reason === "not_owned"
            ? "告知用户：该订单存在，但不在当前登录的账号下，系统无权展示其信息。建议核对该订单是否为本人订单、或检查当前登录的账号。不要透露订单任何信息，不要说'系统权限受限'。"
            : "告知用户：订单系统当前查询权限受限，建议稍后重试。不要透露订单任何信息，不要编造订单状态。";
        break;
      case "error":
        instruction = "告知订单系统暂时不可用，请稍后重试。不要编造订单状态。";
        break;
    }

    const reply = await brain.compose(dialogue(state.messages), instruction, facts);
    return {
      messages: [new AIMessage(reply)],
      orderResult: result,
      awaiting: null,
      queryPaused: false,
      askRounds: 0,
      pendingWrite: null, // ★ 换单查询意味着放弃当前写确认
      writeIntent: null,
      pendingIntents: [], // ★ 不变量2：换单查询清队列
      helpGiven: [], // ★ 台阶清零重来
    };
  }

  async function answerNew(state: CSStateType): Promise<Partial<CSStateType>> {
    const wasWaiting = state.awaiting !== null;
    const count = wasWaiting ? state.offTopicCount + 1 : 0;
    let instruction: string;
    if (!wasWaiting) {
      instruction =
        "回应用户的新问题。不知道或做不到的事如实说明，不承诺时效、赔付、退货资格等无法确认的事。";
    } else if (count <= CONFIG.maxPullBack) {
      instruction =
        "用户换了话题，先回答/回应新问题（不知道就如实说），最后用一句话提醒还有待确认的操作或查询。";
    } else {
      instruction =
        "用户已连续多次换话题。只回应新问题，不要再主动提之前的操作；语气自然，不表现出不耐烦。";
    }
    let facts = recentAiFacts(state.messages);
    if (state.turn?.intents.includes("receipt_question")) {
      instruction = "根据回执解释用户追问的操作和依据。区分用户陈述、登记内容和已核实的事实。没有关联订单号时明确说明，禁止从历史查询推断关联。投诉登记不能证明扣款事实，不能声称已查过支付流水。";
      facts = { ...facts, 最近操作回执: JSON.stringify(state.writeReceipt ?? null) };
    }
    const reply = await brain.compose(dialogue(state.messages), instruction, facts);
    return {
      messages: [new AIMessage(reply)],
      awaiting: wasWaiting ? state.awaiting : null,
      queryPaused: wasWaiting,
      offTopicCount: count,
    };
  }

  async function resumeOrder(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "用户表示继续查询订单。请用户提供订单号。",
      {}
    );
    return { messages: [new AIMessage(reply)], awaiting: "order_id", queryPaused: false };
  }

  /** 取消：清空一切等待态（含待确认写操作和队列） */
  async function cancel(state: CSStateType): Promise<Partial<CSStateType>> {
    const hasFlow = state.awaiting !== null || state.queryPaused;
    const cancelingWrite = state.awaiting === "write_confirm";
    const reply = await brain.compose(
      dialogue(state.messages),
      cancelingWrite
        ? "用户取消了待确认的操作。简短确认已取消、没有执行任何操作；欢迎随时再来。"
        : hasFlow
        ? "用户取消了查询。简短确认已停止，欢迎随时再来。不要追问任何信息。"
        : "用户在告别或表示不想继续对话。简短友好地道别，不追问、不推销任何功能。",
      {}
    );
    audit(cancelingWrite ? "write_cancelled" : "flow_cancelled", {
      pendingId: state.pendingWrite?.id ?? null,
    });
    return {
      messages: [new AIMessage(reply)],
      awaiting: null,
      queryPaused: false,
      askRounds: 0,
      pendingWrite: null,
      writeIntent: null,
      pendingIntents: [], // ★ 不变量2：取消清队列
      helpGiven: [],
    };
  }

  async function handoff(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "用户希望转人工。诚实说明：人工服务尚未接入，当前无法转接；表达歉意，说明可继续尝试自助服务。禁止说'正在为您转接'。",
      {}
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: null,
      queryPaused: false,
      pendingWrite: null,
      pendingIntents: [], // ★ 不变量2：转人工清队列
    };
  }

  async function chat(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "回应用户的寒暄，简短友好，可顺势询问需要什么帮助。",
      recentAiFacts(state.messages)
    );
    return { messages: [new AIMessage(reply)] };
  }

  async function clarify(state: CSStateType): Promise<Partial<CSStateType>> {
    const rounds = state.clarifyRounds + 1;
    // ★ 兜底分支红线：本轮什么都没执行（本轮实测：LLM 把"需要"脑补成"收到确认，将提交退货"）
    const guard = " 红线：本轮没有执行任何操作，禁止声称收到确认，禁止承诺办理或提交任何操作。";
    let instruction: string;
    if (rounds === 1)
      instruction = "没能理解用户的意思。友好地请用户具体说明需求（如查订单、咨询问题）。" + guard;
    else if (rounds === 2)
      instruction =
        "再次没能理解用户。这次不要笼统追问，改为列出选项：'您可以：1) 发送订单号查询订单状态；2) 描述您遇到的售后问题'。" +
        guard;
    else
      instruction =
        "多次未能理解用户。停止追问，礼貌说明暂时无法定位需求，欢迎用户稍后换种说法再来，不再输出新的问题。" +
        guard;
    // ★ L3：clarify 走 sessionFacts——操作账本随行，用户问"我刚才的退货提交了吗"时 LLM 有事实可依
    const reply = await brain.compose(
      dialogue(state.messages),
      instruction,
      sessionFacts(state, recentAiFacts(state.messages))
    );
    return { messages: [new AIMessage(reply)], clarifyRounds: rounds };
  }

  /** ★ 诚实拒绝的延伸路径——按拒绝类型分组的事实清单。
   * LLM 按用户实际诉求挑对应组引用，禁用无关组。
   * ★ 维护纪律：能力边界移动时（新功能上线/下线）必须同步这里——
   * 和 CAPABILITIES 正负例是同一次改动的三个动作之一 */
  const DECLINE_PATHS: Record<string, string> = {
    "资金/扣款":
      "退款进度：在支付渠道（支付宝/微信等）账单详情查看；" +
      "扣款争议：本系统可为您登记投诉（说'我要投诉'即可），钱款退回争议请同时联系支付渠道申诉",
    投诉:
      "本系统可为您登记投诉（直接说'我要投诉'并说明情况即可，登记后按平台流程处理）；" +
      "也可走平台APP'我的订单-投诉与建议'入口",
    退款办理:
      "退货可在本系统办理：提供订单号后说'我要退货'，系统确认后提交申请；" +
      "退款进度需在支付渠道查看",
    人工服务: "人工客服通道尚未接入，请通过平台APP'联系客服'入口",
    查询类: "本系统可凭订单号查询订单状态和物流轨迹（不含支付/扣款信息）",
  };

  async function honestDecline(state: CSStateType): Promise<Partial<CSStateType>> {
    const n = state.declineCount + 1;
    const instruction =
      n >= CONFIG.maxDecline
        ? `用户再次请求系统做不到的事（大意：${state.turn?.summary}）。简短说明办不到即可，不要再推销订单查询功能。
★ 红线：涉及退款/核实的，禁止承诺系统会核实、处理或跟进；只陈述"延伸路径"里有的事实，不要编造入口。`
        : `用户请求的事超出系统能力（大意：${state.turn?.summary}）。诚实说明办不到，不找借口、不假装可以。
★ 必须给出现实可行的自助路径：只引用"延伸路径"中与用户诉求对应的那一组，不相关的组不要提。
★ 红线：订单查询只返回订单状态和物流轨迹，不含任何支付/扣款信息——禁止暗示查询能发现扣款异常或解决扣款纠纷；
涉及退款/核实的，禁止承诺系统会核实、处理或跟进。`;
    const reply = await brain.compose(dialogue(state.messages), instruction, {
      // 不再手写"系统能力"——compose factBlock 已带全量 CAPABILITIES
      延伸路径: Object.entries(DECLINE_PATHS)
        .map(([k, v]) => `【${k}】${v}`)
        .join("\n"),
      ...recentAiFacts(state.messages),
    });
    return { messages: [new AIMessage(reply)], declineCount: n };
  }

  async function apologize(state: CSStateType): Promise<Partial<CSStateType>> {
    const n = state.frustratedCount + 1;
    const instruction =
      n >= CONFIG.maxFrustrated
        ? "用户已连续多次表达不满。停止解释、不再推销任何功能，用一两句话礼貌收尾。"
        : "用户对服务表达了不满。不辩解、不还嘴、不过度道歉；简短承认能力有限，说明只能根据订单号被动查询当前状态。禁止说'帮您盯着''有更新通知您'等暗示主动跟踪或推送的话。";
    const reply = await brain.compose(dialogue(state.messages), instruction, {});
    return { messages: [new AIMessage(reply)], frustratedCount: n };
  }

  async function introduceCapabilities(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "用户询问你能做什么。基于以下能力清单如实介绍，不要夸大。",
      {}
    );
    return { messages: [new AIMessage(reply)] };
  }

  /** ★ 账号找回：understand 判 account_recovery 时走这里（不能依赖"先登录"） */
  async function accountRecovery(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "用户忘记/找不回登录账号。如实告知：账号找回不在本系统可代办范围内，给出现实可行的自助路径，不要编造系统功能。注意：指引不能依赖'先登录'（用户正登不上）。",
      {
        // ★ 修：删手写"系统能力"——compose factBlock 已带全量 CAPABILITIES，
        // 手写版已与能力边界脱节（无退款/投诉），是三份打架清单的最后一份
        账号找回路径:
          "通过平台 APP/网站的登录页'忘记密码'，用绑定的手机号或邮箱找回；若绑定信息也丢失，需通过平台官方人工客服申诉（本系统人工通道尚未接入）",
      }
    );
    return { messages: [new AIMessage(reply)], awaiting: null, action: "account_recovery" };
  }

  /** 读工具通道（loop 收在节点内部；不写 orderResult） */
  async function useTools(state: CSStateType): Promise<Partial<CSStateType>> {
    const newMsgs = await brain.agentLoop(state.messages, ALL_READ_TOOLS); // ★ 只传读注册表
    return {
      messages: newMsgs,
      awaiting: null,
      queryPaused: false,
      askRounds: 0,
      pendingWrite: null,
      pendingIntents: [], // ★ 不变量2：换读工具清队列
      helpGiven: [],
    };
  }

  /** ★ 闸 1：写请求 → 规划 + 校验 + 请求确认。这个节点绝不执行写操作 */
  async function writeConfirm(state: CSStateType): Promise<Partial<CSStateType>> {
    const ctx: UnderstandContext = {
      awaiting: state.awaiting,
      queryPaused: state.queryPaused,
      clarifyRounds: state.clarifyRounds,
      offTopicCount: state.offTopicCount,
      frustratedCount: state.frustratedCount,
      declineCount: state.declineCount,
    };

    const plans = await brain.planWrite(dialogue(state.messages), ctx);

    if (plans.length === 0) {
      // 没有可执行计划时，不能假定缺的是订单号。
      return {
        messages: [new AIMessage("请再说明一下您想办理的事项和具体情况，方便我核对您的需求。")],
        action: "clarify",
        awaiting: null,
        clarifyRounds: state.clarifyRounds + 1,
      };
    }

    const [first, ...rest] = plans;
    const tool = ALL_WRITE_TOOLS.find((t) => t.name === first.toolName);
    if (!tool) {
      // planWrite 已过滤幻觉工具名，双保险
      audit("write_plan_rejected", { reason: "unknown_tool", toolName: first.toolName });
      const reply = await brain.compose(
        dialogue(state.messages),
        "用户请求的操作系统暂不支持。如实说明，不要声称已处理。",
        {}
      );
      return {
        messages: [new AIMessage(reply)],
        awaiting: null,
        pendingWrite: null,
        pendingIntents: [],
        helpGiven: [],
      };
    }

    // ★ A：身份类参数程序侧回填（与 fillSlot 同一原则：orderId 不信 LLM 抽取）。
    // P0-2 语义不变：只在槽为空时填——用户若为这个意图指定了别的单号，不覆盖
    const lastHuman = [...state.messages].reverse().find((m) => m.getType() === "human");
    const userText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
    const extractedOrderId = ORDER_EXTRACT_REGEX.exec(userText)?.[0];
    const firstArgs =
      extractedOrderId && !first.args.orderId ? { ...first.args, orderId: extractedOrderId } : first.args;

    // ★ 修B升级（L4）：队列项补槽来源 = 会话槽记忆 + 本轮候选（本轮优先，只填空槽 P0-2）
    const slotCands = { ...(state.rememberedSlots ?? {}), ...(state.turn?.slotCandidates ?? {}) };
    const restFilled = rest.map((p) => {
      const t = ALL_WRITE_TOOLS.find((x) => x.name === p.toolName);
      if (!t || Object.keys(slotCands).length === 0) return p;
      return { ...p, args: fillMissingSlots(t, p.args, slotCands) }; // ★ P0-2：只填空槽
    });

    // ★ 修D：规划结果永久审计——下次再出"槽丢了"，看这行就知道是 LLM 没抽还是程序没传
    audit("write_planned", {
      first: { toolName: first.toolName, args: firstArgs },
      queue: restFilled.map((p) => ({ toolName: p.toolName, args: p.args })),
    });

    const missing = missingSlots(tool, firstArgs);

    if (missing.length === 0) {
      // ★ 门开带队列返回；被预检/资格拒绝→自动推进（本轮实测的死信在这封死）
      return await gateAndAdvance(state, { ...first, args: firstArgs }, restFilled);
    }

    if (tool.name === "submit_complaint") {
      const ask = await askSlotFor(state, tool.name, firstArgs, missing);
      return { ...ask, pendingWrite: null, pendingIntents: restFilled };
    }

    // 缺槽 → 槽位等待态（只缺 orderId 时沿用 order_id 语义，向后兼容旧台阶）
    const onlyOrderId = missing.length === 1 && missing[0] === "orderId";
    const missingCn = missing.map(slotLabel); // ★ 修：人话标签进指令和处境卡，生参数名不给 LLM
    const reply = await brain.compose(
      dialogue(state.messages),
      `根据"处境卡"接住用户上一句话：还差 ${missingCn.join("、")}，请用户补充（严格按"本轮策略"：首次追问自然地要，不堆砌格式说明）。
红线：本轮没有执行任何查询或操作，禁止暗示结果；不要预承诺能办成。
★ 禁止说"收到后我帮您提交/收到即办理"类的话——提交前必须经过用户的确认，确认请求只能由系统在信息补齐后发起；本轮只做一件事：要缺的信息。
★ 确认环节尚未开启——禁止请用户"回复确认"。`,
      {
        ...askSituationFacts(state, { goal: first.summary, missing: missingCn }),
        ...enumOptions(tool, missing), // ★ 修：枚举可选值进 facts，防 LLM 自创选项
        写意图备忘: `已记下要办"${first.summary}"，信息补齐后进入确认环节`,
      }
    );
    return {
      messages: [new AIMessage(reply)],
      action: onlyOrderId ? ("ask_order" as const) : ("ask_slot" as const),
      awaiting: onlyOrderId ? ("order_id" as const) : ("slot" as const),
      pendingWrite: null,
      writeIntent: { toolName: first.toolName, args: firstArgs, missing },
      pendingIntents: restFilled, // ★ 修B：队列从现在就入库（已补槽版）
      askRounds: state.askRounds + 1,
      helpGiven: withHelpGiven(state),
    };
  }

  /** ★ 闸 2 + 可靠性：只在确认后执行；幂等键去重；回执写回 state */
  async function executeWrite(state: CSStateType): Promise<Partial<CSStateType>> {
    const pending = state.pendingWrite;
    if (!pending || state.awaiting !== "write_confirm") {
      audit("write_rejected", { reason: "no_pending" });
      const reply = await brain.compose(
        dialogue(state.messages),
        "用户说要确认，但当前没有待确认的操作。如实说明，不要执行任何操作。",
        {}
      );
      return {
        messages: [new AIMessage(reply)],
        awaiting: null,
        pendingWrite: null,
        writeIntent: null,
        pendingIntents: [],
      };
    }

    const tool = ALL_WRITE_TOOLS.find((t) => t.name === pending.toolName);
    if (!tool) {
      audit("write_rejected", { reason: "unknown_tool", id: pending.id });
      const reply = await brain.compose(
        dialogue(state.messages),
        "待执行的操作已不可用。如实说明操作未执行，请用户重新描述需求。",
        {}
      );
      return {
        messages: [new AIMessage(reply)],
        awaiting: null,
        pendingWrite: null,
        writeIntent: null,
        pendingIntents: [],
      };
    }

    // ★ 幂等执行：pending.id 全生命周期唯一；run 内的资格拒绝=最终结果（可缓存），基础设施异常=throw（不缓存）
    const result = await executeWriteIdempotent(pending.id, () => tool.run(pending.args));
    audit("write_executed", {
      id: pending.id,
      toolName: pending.toolName,
      status: result.status,
      receiptId: result.receiptId,
      deduped: result.deduped,
    });

    const receipt = {
      receiptId: result.receiptId,
      toolName: pending.toolName,
      status: result.status,
      orderId: result.orderId,
      finishedAt: result.finishedAt,
      deduped: result.deduped,
    };

    // ★ 回执程序模板直出，不走 LLM（受理号是事实类内容）
    const opLabel = (pending as { summary?: string }).summary ?? tool.description;
    const receiptText =
      result.status === "submitted"
        ? `【操作回执】${opLabel}已提交，受理号：${result.receiptId}${result.detail ? `（${result.detail}）` : ""}。后续结果以审核/处理通知为准。`
        : `【操作回执】${opLabel}未能提交：${result.detail ?? "系统限制"}`;

    const prevOpResult =
      result.status === "submitted"
        ? `前一项操作（${opLabel}）已提交成功`
        : `前一项操作（${opLabel}）未能提交`;

    // ★ 队列推进走统一推进点（循环推进，中途被拒不再死信）
    const adv =
      (state.pendingIntents ?? []).length > 0
        ? await advanceQueue(state, state.pendingIntents, pending.args, prevOpResult)
        : ({
            messages: [] as BaseMessage[],
            awaiting: null,
            writeIntent: null,
            askRounds: 0,
            helpGiven: [],
            pendingIntents: [],
          } as Partial<CSStateType>);

    return {
      messages: [new AIMessage(receiptText), ...(adv.messages ?? [])],
      awaiting: adv.awaiting ?? null,
      pendingWrite: adv.pendingWrite ?? null,
      writeIntent: adv.writeIntent ?? null,
      // ★ 显式取值（修 Cannot find name：不能简写）
      askRounds: adv.askRounds ?? 0,
      helpGiven: adv.helpGiven ?? [],
      pendingIntents: adv.pendingIntents ?? [],
      writeReceipt: receipt,
      operationLog: [...(state.operationLog ?? []), { ...receipt, summary: opLabel }], // ★ L2：账本落账
    };
  }

  /** ★ 队列推进——全系统唯一消费 pendingIntents 的地方：
   * 逐项发起各自的确认门/补槽，直到有一扇门打开或队列清空；绝不自动执行写操作 */
  async function advanceQueue(
    state: CSStateType,
    queue: Array<{ toolName: string; args: Record<string, unknown>; summary: string }>,
    sharedArgs: Record<string, unknown>,
    firstNote: string
  ): Promise<Partial<CSStateType>> {
    const messages: BaseMessage[] = [];
    let remaining = queue;
    let note = firstNote;

    while (remaining.length > 0) {
      const [next, ...rest] = remaining;
      const nextTool = ALL_WRITE_TOOLS.find((t) => t.name === next.toolName);
      if (!nextTool) {
        remaining = rest;
        continue;
      }
      const nextArgs = propagateSharedSlots(sharedArgs, next.args); // ★ P0-3：只填空槽
      const nextMissing = missingSlots(nextTool, nextArgs);
      const r =
        nextMissing.length > 0
          ? await askSlotFor(state, nextTool.name, nextArgs, nextMissing)
          : await beginWriteConfirmation(
              state,
              { toolName: next.toolName, args: nextArgs, summary: next.summary },
              note
            );
      messages.push(...(r.messages ?? []));
      if (r.awaiting === "write_confirm" || r.awaiting === "slot") {
        return {
          messages,
          awaiting: r.awaiting,
          pendingWrite: r.pendingWrite ?? null,
          writeIntent: r.writeIntent ?? null,
          askRounds: r.askRounds ?? 0,
          helpGiven: r.helpGiven ?? [],
          pendingIntents: rest,
        };
      }
      // 被拒 → 继续推进下一项（三个意图时第二项也被拒，第三项不再死信）
      note = `前一项操作（${next.summary}）无法办理`;
      remaining = rest;
    }
    return {
      messages,
      awaiting: null,
      pendingWrite: null,
      writeIntent: null,
      pendingIntents: [],
    };
  }

  /** ★ 确认门统一入口：门开→带队列返回；被拒→自动推进。
   * writeConfirm / fillSlot 都走这里，executeWrite 执行完直接调 advanceQueue */
  async function gateAndAdvance(
    state: CSStateType,
    plan: { toolName: string; args: Record<string, unknown>; summary: string },
    queue: Array<{ toolName: string; args: Record<string, unknown>; summary: string }>,
    prevOpResult?: string
  ): Promise<Partial<CSStateType>> {
    const gate = await beginWriteConfirmation(state, plan, prevOpResult);
    if (gate.awaiting === "write_confirm" || gate.awaiting === "slot")
      return { ...gate, pendingIntents: queue };
    const adv =
      queue.length > 0
        ? await advanceQueue(state, queue, plan.args, `前一项操作（${plan.summary}）无法办理`)
        : ({
            messages: [] as BaseMessage[],
            awaiting: null,
            writeIntent: null,
            askRounds: 0,
            helpGiven: [],
            pendingIntents: [],
          } as Partial<CSStateType>);
    return { ...adv, messages: [...(gate.messages ?? []), ...(adv.messages ?? [])] };
  }

  async function beginWriteConfirmation(
    state: CSStateType,
    plan: { toolName: string; args: Record<string, unknown>; summary: string },
    prevOpResult?: string // ★ 队列推进时由 executeWrite 传入，首项确认时为 undefined
  ): Promise<Partial<CSStateType>> {
    const tool = ALL_WRITE_TOOLS.find((t) => t.name === plan.toolName);
    if (!tool) {
      audit("write_plan_rejected", { reason: "unknown_tool", toolName: plan.toolName });
      const reply = await brain.compose(
        dialogue(state.messages),
        "用户请求的操作系统暂不支持。如实说明，不要声称已处理。",
        {}
      );
      return {
        messages: [new AIMessage(reply)],
        awaiting: null,
        pendingWrite: null,
        writeIntent: null,
        helpGiven: [],
      };
    }

    const parsed = tool.schema.safeParse(plan.args);
    if (!parsed.success) {
      audit("write_plan_rejected", {
        reason: "invalid_args",
        toolName: plan.toolName,
        issues: parsed.error.issues.map((i) => i.message),
      });
      const invalid = parsed.error.issues.map((i) => i.path.join("."));
      return askSlotFor(state, plan.toolName, plan.args, invalid, true);
    }

    const args = parsed.data as Record<string, unknown>;
    const argOrderId = args.orderId;
    if (typeof argOrderId === "string") {
      const pre = await brain.findOrder(argOrderId);
      if (pre.status !== "found") {
        audit("write_plan_rejected", { reason: `precheck_${pre.status}`, toolName: plan.toolName });
        // ★ P0-5 话术分流：forbidden 不携带任何订单状态信息
        const instruction =
          (pre.status === "forbidden"
            ? pre.reason === "not_owned"
              ? "该订单不在当前登录的账号下，系统无权办理。如实告知，建议核对该订单是否为本人订单、或检查当前登录账号。不要透露订单任何信息。"
              : "订单系统当前查询权限受限，暂时无法办理，建议稍后重试。不要编造订单状态。"
            : pre.status === "not_found"
            ? "未找到该订单，无法办理。请用户核对订单号后重新发送。不要猜测原因。"
            : "订单系统暂时不可用，请稍后重试。不要编造任何订单信息。") +
          " ★ 只说这一项操作无法办理：禁止替任何其他操作发起确认或预告处理结果。";
        const reply = await brain.compose(dialogue(state.messages), instruction, {
          订单号: argOrderId,
        });
        return {
          messages: [new AIMessage(reply)],
          awaiting: null,
          pendingWrite: null,
          writeIntent: null,
          helpGiven: [],
        };
      }

      const denied = ineligibleReason(plan.toolName, pre.orderStatus);
      if (denied) {
        audit("write_plan_rejected", {
          reason: "status_ineligible",
          toolName: plan.toolName,
          orderStatus: pre.orderStatus,
        });
        // 用户本人的订单：诚实告知状态（这不是泄露，是服务）
        // ★ 修：队列推进时 facts/指令携带"前一项操作结果"——
        // 不知道这个信息，话术会把已成功的退货也说成"都无法办理"（剧本1实测的谎报）
        const reply = await brain.compose(
          dialogue(state.messages),
          `${prevOpResult ? `★ 注意：${prevOpResult}——那是另一件事，禁止把它说成失败或与本次拒绝混为一谈。` : ""}用户要办理的操作，该订单当前状态无法办理。如实告知订单当前状态和无法办理的原因；可以说明等订单状态变化后再来办理，但不要承诺届时一定能办成。★ 只说这一项操作办不了：禁止提及、暗示用户本轮提到的其他请求，禁止替任何其他操作发起确认或预告处理结果。`,
          {
            订单号: argOrderId,
            订单当前状态: pre.orderStatus,
            无法办理的操作: plan.summary,
            前一项操作结果: prevOpResult ?? "无", // ★
          }
        );
        return {
          messages: [new AIMessage(reply)],
          awaiting: null,
          pendingWrite: null,
          writeIntent: null,
          helpGiven: [],
        };
      }
    }

    const pending = {
      id: randomUUID(), // ★ 幂等键在此诞生
      toolName: tool.name,
      args,
      summary: plan.summary,
      createdAt: new Date().toISOString(),
    };
    audit("write_pending", { id: pending.id, toolName: pending.toolName, args: pending.args });

    let reply: string;
    if (tool.name === "submit_complaint") {
      const order = argOrderId ? `（关联订单 ${argOrderId}）` : "（未关联订单）";
      reply = `请核对投诉内容${order}：${args.category}，${args.detail}。回复“确认”后提交投诉，回复“取消”则放弃。`;
    } else {
      reply = await brain.compose(
        dialogue(state.messages),
        `请用户确认写操作："${plan.summary}"。明确说明：回复"确认"后系统才会执行，回复"取消"则放弃。禁止声称已执行或已受理。
★ 只确认"操作内容"这一项——禁止提及、列举或暗示用户本轮提到的其他请求（队列中的其他操作会各自单独确认）。`,
        { 操作内容: plan.summary }
      );
    }
    return {
      messages: [new AIMessage(reply)],
      awaiting: "write_confirm",
      pendingWrite: pending,
      queryPaused: false,
      askRounds: 0,
      writeIntent: null,
      helpGiven: [],
    };
  }

  /** 槽位等待态的追问（复用处境卡+台阶）；invalid=true 时是"格式修正"而非"补缺" */
  async function askSlotFor(
    state: CSStateType,
    toolName: string,
    args: Record<string, unknown>,
    missing: string[],
    invalid = false
  ): Promise<Partial<CSStateType>> {
    const tool = ALL_WRITE_TOOLS.find((t) => t.name === toolName);
    const desc = tool?.description ?? "";
    const missingCn = missing.map(slotLabel); // ★ 修：人话标签，生参数名不给 LLM
    const options = enumOptions(tool, missing);
    let reply: string;
    if (toolName === "submit_complaint") {
      reply = `请${invalid ? "核对并重新提供" : "补充"}${missingCn.join("、")}。`;
      if (missing.includes("category")) reply += `投诉分类可选：${Object.values(options).join("、")}。`;
      if (missing.includes("orderId")) reply += "订单号格式为 ORD- 加六位数字。";
    } else {
      reply = await brain.compose(
        dialogue(state.messages),
        invalid
          ? `用户提供的部分信息格式不正确（涉及：${missingCn.join("、")}）。说明需要的格式，请核对后重新发送。红线：本轮没有执行任何操作，禁止暗示查询结果或已提交。`
          : `根据"处境卡"接住用户上一句话：还差 ${missingCn.join("、")}，请用户补充（严格按"本轮策略"：首次追问自然地要，不堆砌格式说明）。
红线：本轮没有执行任何查询或操作，禁止暗示结果；不要预承诺能办成。
★ 禁止说"收到后我帮您提交/收到即办理"类的话——提交前必须经过用户的确认，确认请求只能由系统在信息补齐后发起；本轮只做一件事：要缺的信息。
★ 确认环节尚未开启——禁止请用户"回复确认"。
可选分类只能引用事实里给出的可选值，禁止自创。`,
        {
          ...askSituationFacts(state, { goal: `办理${desc}`, missing: missingCn }),
          ...options,
        }
      );
    }
    return {
      messages: [new AIMessage(reply)],
      action: "ask_slot" as const,
      awaiting: "slot" as const,
      writeIntent: { toolName, args, missing },
      askRounds: state.askRounds + 1,
      helpGiven: withHelpGiven(state),
    };
  }

  /** ★ 槽位填充：来源分层——orderId 走程序正则（不经 LLM），自由文本槽走 slotCandidates；
   * 合并只填 missing（P0-2），齐了进同一道确认门 */
  async function fillSlot(state: CSStateType): Promise<Partial<CSStateType>> {
    const wi = state.writeIntent;
    if (!wi) {
      // 防御：槽位态丢失 → 回常规理解
      const reply = await brain.compose(dialogue(state.messages), "请用户说明需要办理什么。", {});
      return { messages: [new AIMessage(reply)], awaiting: null };
    }

    const tool = ALL_WRITE_TOOLS.find((t) => t.name === wi.toolName);
    if (!tool) {
      audit("write_plan_rejected", { reason: "unknown_tool", toolName: wi.toolName });
      const reply = await brain.compose(
        dialogue(state.messages),
        "要办理的操作已不可用。如实说明未执行任何操作，请用户重新描述需求。",
        {}
      );
      return {
        messages: [new AIMessage(reply)],
        awaiting: null,
        writeIntent: null,
        pendingIntents: [],
      };
    }

    const lastHuman = [...state.messages].reverse().find((m) => m.getType() === "human");
    const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
    const oid = ORDER_EXTRACT_REGEX.exec(lastText)?.[0];
    const candidates: Record<string, unknown> = { ...(state.turn?.slotCandidates ?? {}) };
    if (oid) candidates.orderId = oid; // 程序正则优先于 LLM 抽取

    const args = fillMissingSlots(tool, wi.args, candidates); // ★ P0-2
    const missing = missingSlots(tool, args);
    if (missing.length > 0) return askSlotFor(state, wi.toolName, args, missing);

    const parsed = tool.schema.safeParse(args);
    if (!parsed.success)
      return askSlotFor(state, wi.toolName, args, parsed.error.issues.map((i) => i.path.join(".")), true);

    return gateAndAdvance(
      state,
      { toolName: wi.toolName, args, summary: `办理${tool.description}` },
      state.pendingIntents ?? []
    );
  }

  /** 槽位等待态下的再追问（台阶由 askRounds 驱动，处境卡自动升级话术） */
  async function askSlot(state: CSStateType): Promise<Partial<CSStateType>> {
    const wi = state.writeIntent;
    if (!wi) {
      const reply = await brain.compose(dialogue(state.messages), "请用户说明需要办理什么。", {});
      return { messages: [new AIMessage(reply)], awaiting: null };
    }
    return askSlotFor(state, wi.toolName, wi.args, wi.missing);
  }

  // ── 售前：产品推荐 ──
  async function recommendProduct(state: CSStateType): Promise<Partial<CSStateType>> {
    const turn = state.turn!;
    // rememberedSlots 也会保存写操作等非文本参数；推荐逻辑只消费文本槽位。
    const rememberedTextSlots = Object.fromEntries(
      Object.entries(state.rememberedSlots ?? {}).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string"
      )
    );
    const cands: Record<string, string> = { ...rememberedTextSlots, ...(turn.slotCandidates ?? {}) };
    const keyword = cands.category ?? cands.keyword;
    const scenario = cands.scenario;
    const maxPrice = cands.budget_max ? Number(cands.budget_max.match(/\d+/)?.[0]) || undefined : undefined;

    if (!keyword && !scenario && !maxPrice) {
      // 零偏好：问偏好（复用处境卡）
      const reply = await brain.compose(
        dialogue(state.messages),
        `用户想买商品但没说需求。自然地问使用场景或预算（最多两个问题，不要审问式）。红线：禁止编造任何商品或价格。`,
        askSituationFacts(state, { goal: "商品推荐", missing: ["使用场景或预算"] }),
        { maxLength: 120 }
      );
      return { messages: [new AIMessage(reply)] };
    }

    const found = searchProducts({ keyword, scenario, maxPrice });
    if (found.length === 0) {
      const reply = await brain.compose(
        dialogue(state.messages),
        `没有商品匹配用户需求（检索条件：关键词=${keyword ?? "无"}，场景=${scenario ?? "无"}，价格上限=${maxPrice ?? "无"}）。如实说暂无匹配，建议放宽条件或换个说法。红线：禁止编造商品。`,
        {}
      );
      return { messages: [new AIMessage(reply)] };
    }

    const reply = await brain.compose(
      dialogue(state.messages),
      `基于"匹配商品"事实推荐：最多 3 件，每件一句话说明为什么适合用户需求，结尾问想详细了解哪件。
红线：只推荐事实中存在的商品、价格逐字引用；禁止承诺库存和发货时间；禁止编造折扣。`,
      {
        匹配商品: found
          .slice(0, 3)
          .map((p) => `${p.name}（¥${p.price}）：${p.highlights.join("、")}；适用：${p.scenarios.join("、")}`)
          .join("\n"),
        用户预算: maxPrice ? `¥${maxPrice}` : "未说明",
        用户场景: scenario ?? "未说明",
      },
      { maxLength: 300 }
    );
    return { messages: [new AIMessage(reply)] };
  }

  // ── 售前：场景讲解与匹配 ──
  async function scenarioMatch(state: CSStateType): Promise<Partial<CSStateType>> {
    const text = state.turn?.slotCandidates?.scenario ?? state.turn?.summary ?? "";
    const matches = matchScenario(text);
    if (matches.length === 0) {
      const reply = await brain.compose(
        dialogue(state.messages),
        `用户描述了使用场景但没有商品命中（大意：${text}）。如实说需要更具体的场景（什么时候用/解决什么不舒服），给一个描述示例。红线：禁止编造商品。`,
        {}
      );
      return { messages: [new AIMessage(reply)] };
    }
    const reply = await brain.compose(
      dialogue(state.messages),
      `围绕"用户场景"讲解："场景匹配商品"中每件产品如何对应用户场景里的痛点，最多 3 件，讲解要贴着场景说。
红线：商品与价格只来自事实；禁止承诺效果（如"保证不累"）和库存。`,
      {
        用户场景: text,
        场景匹配商品: matches
          .slice(0, 3)
          .map((p) => `${p.name}（¥${p.price}）：${p.highlights.join("、")}`)
          .join("\n"),
      },
      { maxLength: 300 }
    );
    return { messages: [new AIMessage(reply)] };
  }

  // ── 售前：意向激活（购买犹豫处理） ──
  // ★ 事实纪律：促销内容只从 PROMOTIONS 出。没有匹配的促销就如实说没有——
  // "编一个折扣留住用户"是本节点最大的事故形态
  async function activateIntent(state: CSStateType): Promise<Partial<CSStateType>> {
    const promos = currentPromotions();
    const reply = await brain.compose(
      dialogue(state.messages),
      `用户对购买犹豫或在意价格（大意：${state.turn?.summary}）。
先真诚回应用户的具体犹豫点（不否定用户顾虑、不制造焦虑）；"当前促销"有内容则如实逐条说明（最终价格与优惠以结算页为准）；和犹豫点对不上就如实说暂时没有合适的优惠。
★ 红线：只陈述"当前促销"事实的字面内容——禁止推断多项促销可以叠加使用，除非事实里明说。
不硬推销，给用户决定空间，结尾可以留一个开放式问题。`,
      {
        当前促销: promos.map((p) => `${p.title}：${p.rule}（有效期：${p.endsAt}）`).join("；"),
        用户犹豫点: state.turn?.summary ?? "未知",
        ...recentAiFacts(state.messages),
      },
      { maxLength: 150 }
    );
    return { messages: [new AIMessage(reply)] };
  }

  // ── 售中：忧虑排解 ──
  // ★ 红线与售后对齐：禁止承诺到货时间/赔付结果——政策原文怎么说就怎么引用
  async function reassure(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      `用户在购买前后担心质量、发货、尺寸等问题（大意：${state.turn?.summary}）。
针对用户的具体忧虑点逐条回应，引用政策事实原文；用户的担心政策里没覆盖到，就如实说无法确认，不要用模糊承诺安抚。
红线：禁止承诺具体到货时间或日期；禁止承诺赔付结果或金额；禁止承诺"肯定不会坏"类效果保证。`,
      {
        退换政策: SERVICE_POLICIES.returns,
        质保政策: SERVICE_POLICIES.quality,
        发货政策: SERVICE_POLICIES.shipping,
        用户忧虑点: state.turn?.summary ?? "未知",
        ...recentAiFacts(state.messages),
      },
      { maxLength: 200 }
    );
    return { messages: [new AIMessage(reply)] };
  }

  // ── 售后：流失挽留 ──
  // ★ 红线与全系统对齐：券的金额/有效期是事实类内容——只从"关怀券"事实出，
  // 禁止 LLM 自报额度；发放必须走确认门，禁止未经确认声称已发放
  async function retain(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      `用户非常失望、可能流失（大意：${state.turn?.summary}）。
1) 不辩解、不过度道歉，简短真诚承认体验不佳；
2) 按"处理渠道"说明实际可走的解决路径；
3) 提出可以为其申请关怀券（按"关怀券"事实说）。
★ 红线：禁止请用户"回复确认"——确认环节尚未开启，确认请求只能由系统的确认环节发出。
本轮只做提议：用户表达愿意领券后（如"行吧/券给我/好的"），系统会另行发起正式确认。
禁止声称已发放或已受理。`,
      {
        处理渠道:
          "未发货订单可在'我的订单'直接取消；已收货可提交退货申请，审核结果以通知为准",
        关怀券: "10 元无门槛关怀券，有效期 7 天（需您同意，回复后进入系统确认流程）",
        ...recentAiFacts(state.messages),
      },
      { maxLength: 200 }
    );
    return { messages: [new AIMessage(reply)] };
  }

  return {
    understand,
    decide,
    askOrder,
    helpOrder,
    queryOrder,
    answerNew,
    resumeOrder,
    cancel,
    handoff,
    chat,
    clarify,
    honestDecline,
    apologize,
    introduceCapabilities,
    accountRecovery,
    useTools,
    writeConfirm,
    executeWrite,
    fillSlot,
    askSlot,
    recommendProduct,
    scenarioMatch,
    activateIntent,
    reassure,
    retain,
  };
}
