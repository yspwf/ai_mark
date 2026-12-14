// import { AIMessage, type BaseMessage } from "@langchain/core/messages";
// import { CONFIG, ORDER_FORMAT_REGEX, ORDER_EXTRACT_REGEX } from "./config";
// import { dialogue, type BrainDeps } from "./brain";
// import type { CSStateType, ActionType } from "./state";
// import { ALL_READ_TOOLS } from "./tools";

// /** 提取最近 2 条 AI 回复作为"已说过的话"事实，防跨轮机械重复（跳过工具中间消息） */
// function recentAiFacts(
//   messages: BaseMessage[]
// ): Record<string, string> | undefined {
//   const recent = messages
//     .filter(
//       (m) => m.getType() === "ai" && !((m as AIMessage).tool_calls?.length)
//     )
//     .slice(-2)
//     .map((m, i) => `${i + 1}) ${String(m.content)}`)
//     .join("\n");
//   return recent ? { "已经说过的话（不要重复）": recent } : undefined;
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
//     });
//     return { turn };
//   }

//   // ── 节点 2：决策（纯程序：路由 + 记账） ──
//   function decide(state: CSStateType): Partial<CSStateType> {
//     const turn = state.turn!;
//     const has = (i: string) => turn.intents.includes(i as never);
//     const awaiting = state.awaiting === "order_id";

//     // ★ 确定性护栏：消息里有合法订单号，直接查，不依赖 LLM 判 provide_order_id
//     const lastHuman = [...state.messages]
//       .reverse()
//       .find((m) => m.getType() === "human");
//     const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
//     const hasValidOrderId = ORDER_EXTRACT_REGEX.test(lastText);

//     let action: ActionType;
//     if (has("cancel")) action = "cancel";
//     else if (has("handoff")) action = "handoff";
//     // ★ needs_tools 必须在正则护栏之前：物流查询往往带单号，要进工具通道
//     else if (has("needs_tools")) action = "use_tools";
//     else if (hasValidOrderId) action = "query_order";
//     else if (has("provide_order_id")) action = "query_order";
//     else if (has("capabilities")) action = "introduce_capabilities";
//     else if (has("unsupported")) action = "honest_decline";
//     else if (has("frustrated")) action = "apologize";
//     else if (has("query_order") || has("continue_order")) {
//       action = awaiting ? "help_order" : "ask_order";
//     } else if (has("order_help")) action = "help_order";
//     else if (has("new_question")) action = "answer_new";
//     else if (has("greeting")) action = "chat";
//     else action = "clarify";

//     // ★ 记账规则：各计数器只在自己的动作里保留，其他动作一律归零（use_tools 同理全归零）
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
//     const rounds = state.askRounds + 1;
//     const instruction =
//       rounds >= CONFIG.maxAskRounds
//         ? "用户多次未能提供订单号。告知可以在App'我的订单'页或下单短信中查找；如果还是找不到，说明可以稍后再试。"
//         : `用户想查询订单，但还没有提供完整有效的订单号（用户大意：${state.turn?.summary}）。请用户提供订单号（ORD- 加 6 位数字，如 ORD-123456）。
// 注意：本轮系统没有执行任何订单查询，禁止描述、引用或暗示任何查询结果或订单状态。`;
//     const reply = await brain.compose(dialogue(state.messages), instruction);
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: "order_id",
//       queryPaused: false,
//       askRounds: rounds,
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
//     };
//   }

//   async function queryOrder(state: CSStateType): Promise<Partial<CSStateType>> {
//     const turn = state.turn!;
//     const lastHuman = [...state.messages]
//       .reverse()
//       .find((m) => m.getType() === "human");
//     const text = typeof lastHuman?.content === "string" ? lastHuman.content : "";
//     const orderId =
//       ORDER_EXTRACT_REGEX.exec(text)?.[0] ??
//       (turn.orderIdCandidate && ORDER_FORMAT_REGEX.test(turn.orderIdCandidate)
//         ? turn.orderIdCandidate
//         : null);

//     if (!orderId) {
//       const reply = await brain.compose(
//         dialogue(state.messages),
//         `用户似乎提供了订单号但格式不对（原文：${turn.orderIdCandidate ?? "无"}）。告知需要完整订单号（ORD- 加 6 位数字），请核对后重新发送。`
//       );
//       return { messages: [new AIMessage(reply)], awaiting: state.awaiting };
//     }

//     const result = await brain.findOrder(orderId);
//     const facts: Record<string, string> = { 订单号: result.orderId };
//     let instruction: string;
//     switch (result.status) {
//       case "found":
//         facts["订单状态"] = result.orderStatus!;
//         facts["更新时间"] = result.updatedAt!;
//         instruction =
//           "告知用户订单查询结果。只陈述给出的状态和时间，不要推测后续物流节点或送达时间。";
//         break;
//       case "not_found":
//         instruction = "告知未找到该订单，请用户核对订单号是否正确。不要猜测原因。";
//         break;
//       case "forbidden":
//         instruction =
//           "告知该订单无法为当前账号查询（权限限制），建议核对是否本人订单。不要透露订单任何信息。";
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
//     };
//   }

//   async function answerNew(state: CSStateType): Promise<Partial<CSStateType>> {
//     const wasWaiting = state.awaiting === "order_id";
//     const count = wasWaiting ? state.offTopicCount + 1 : 0;
//     let instruction: string;
//     if (!wasWaiting) {
//       instruction =
//         "回应用户的新问题。不知道或做不到的事如实说明，不承诺时效、赔付、退货资格等无法确认的事。";
//     } else if (count <= CONFIG.maxPullBack) {
//       instruction =
//         "用户换了话题，先回答/回应新问题（不知道就如实说），最后用一句话询问是否还需要继续查询订单。";
//     } else {
//       instruction =
//         "用户已连续多次换话题。只回应新问题，不要再主动提订单查询；语气自然，不表现出不耐烦。";
//     }
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       instruction,
//       recentAiFacts(state.messages)
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: wasWaiting ? "order_id" : null,
//       queryPaused: wasWaiting,
//       offTopicCount: count,
//     };
//   }

//   async function resumeOrder(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       "用户表示继续查询订单。请用户提供订单号。"
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: "order_id",
//       queryPaused: false,
//     };
//   }

//   /** 取消：区分"取消查询"与"纯告别"——有流程在跑才说"已停止" */
//   async function cancel(state: CSStateType): Promise<Partial<CSStateType>> {
//     const hasFlow = state.awaiting === "order_id" || state.queryPaused;
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       hasFlow
//         ? "用户取消了查询。简短确认已停止，欢迎随时再来。不要追问任何信息。"
//         : "用户在告别或表示不想继续对话。简短友好地道别，不追问、不推销任何功能。"
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: null,
//       queryPaused: false,
//       askRounds: 0,
//     };
//   }

//   async function handoff(state: CSStateType): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       "用户希望转人工。诚实说明：人工服务尚未接入，当前无法转接；表达歉意，说明可继续尝试自助服务。禁止说'正在为您转接'。"
//     );
//     return {
//       messages: [new AIMessage(reply)],
//       awaiting: null,
//       queryPaused: false,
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
//     let instruction: string;
//     if (rounds === 1) {
//       instruction = "没能理解用户的意思。友好地请用户具体说明需求（如查订单、咨询问题）。";
//     } else if (rounds === 2) {
//       instruction =
//         "再次没能理解用户。这次不要笼统追问，改为列出选项：'您可以：1) 发送订单号查询订单状态；2) 描述您遇到的售后问题'。";
//     } else {
//       instruction =
//         "多次未能理解用户。停止追问，礼貌说明暂时无法定位需求，欢迎用户稍后换种说法再来，不再输出新的问题。";
//     }
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       instruction,
//       recentAiFacts(state.messages)
//     );
//     return { messages: [new AIMessage(reply)], clarifyRounds: rounds };
//   }

//   /** 能力拒绝：第 maxDecline 次起不再重复推销功能 */
//   async function honestDecline(
//     state: CSStateType
//   ): Promise<Partial<CSStateType>> {
//     const n = state.declineCount + 1;
//     const instruction =
//       n >= CONFIG.maxDecline
//         ? `用户再次请求系统做不到的事（大意：${state.turn?.summary}）。简短说明办不到即可，不要再推销订单查询功能。`
//         : `用户请求的事超出系统能力（大意：${state.turn?.summary}）。诚实说明办不到，不找借口、不假装可以；然后给出系统实际能提供的帮助（如提供订单号查询状态）。`;
//     const reply = await brain.compose(dialogue(state.messages), instruction, {
//       系统能力:
//         "根据订单号查询订单状态/物流轨迹；查询退换货政策；一般咨询解答（不承诺时效、赔付、退货资格）",
//     });
//     return { messages: [new AIMessage(reply)], declineCount: n };
//   }

//   /** 不满：第 maxFrustrated 次起收口，不再推销功能 */
//   async function apologize(state: CSStateType): Promise<Partial<CSStateType>> {
//     const n = state.frustratedCount + 1;
//     const instruction =
//       n >= CONFIG.maxFrustrated
//         ? "用户已连续多次表达不满。停止解释、不再推销任何功能，用一两句话礼貌收尾。"
//         : "用户对服务表达了不满。不辩解、不还嘴、不过度道歉；简短承认能力有限，说明只能根据订单号被动查询当前状态。禁止说'帮您盯着''有更新通知您'等暗示主动跟踪或推送的话。";
//     const reply = await brain.compose(dialogue(state.messages), instruction);
//     return { messages: [new AIMessage(reply)], frustratedCount: n };
//   }

//   /** 介绍系统能力（内容来自固定清单，零编造风险；★ 清单已含新工具） */
//   async function introduceCapabilities(
//     state: CSStateType
//   ): Promise<Partial<CSStateType>> {
//     const reply = await brain.compose(
//       dialogue(state.messages),
//       "用户询问你能做什么。基于以下能力清单如实介绍，不要夸大。",
//       {
//         能力清单:
//           "支持：1) 根据订单号查询订单状态；2) 根据订单号查询物流轨迹；3) 查询退换货政策；4) 一般咨询解答。暂不支持：查天气、联系配送员、修改配送信息、查库存、列出全部订单、代办退单、转人工。",
//       }
//     );
//     return { messages: [new AIMessage(reply)] };
//   }

//   /** ★ 新节点：工具通道（loop 收在节点内部；不写 orderResult——它保持"确定性查询"语义） */
//   async function useTools(state: CSStateType): Promise<Partial<CSStateType>> {
//     const newMsgs = await brain.agentLoop(state.messages, ALL_READ_TOOLS);
//     return {
//       messages: newMsgs,
//       awaiting: null,
//       queryPaused: false,
//       askRounds: 0,
//     };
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
//     useTools,
//   };
// }

import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { randomUUID } from "node:crypto";
import { CONFIG, ORDER_FORMAT_REGEX, ORDER_EXTRACT_REGEX } from "./config";
import { dialogue, type BrainDeps, type UnderstandContext } from "./brain";
import type { CSStateType, ActionType } from "./state";
import { ALL_READ_TOOLS, ALL_WRITE_TOOLS } from "./tools";
import { executeWriteIdempotent } from "./write-repository";
import { audit } from "./audit";
import { nullish } from "zod";

/** 提取最近 2 条 AI 回复作为"已说过的话"事实，防跨轮机械重复（跳过工具中间消息） */
// function recentAiFacts(
//   messages: BaseMessage[]
// ): Record<string, string> | undefined {
//   const recent = messages
//     .filter((m) => m.getType() === "ai" && !((m as AIMessage).tool_calls?.length))
//     .slice(-2)
//     .map((m, i) => `${i + 1}) ${String(m.content)}`)
//     .join("\n");
//   return recent ? { "已经说过的话（不要重复）": recent } : undefined;
// }

/** 提取最近 2 条 AI 回复作为"已说过的话"事实，防跨轮机械重复
 *  （跳过工具中间消息）。没有可提取的回复时返回空对象——调用方永远拿到 Record */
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
    : {}; // ★ 空对象代替 undefined
}


export function createNodes(brain: BrainDeps) {
  // ── 节点 1：理解（把账本一起交给大脑） ──
  async function understand(state: CSStateType): Promise<Partial<CSStateType>> {
    const turn = await brain.understand(state.messages, {
      awaiting: state.awaiting,
      queryPaused: state.queryPaused,
      clarifyRounds: state.clarifyRounds,
      offTopicCount: state.offTopicCount,
      frustratedCount: state.frustratedCount,
      declineCount: state.declineCount,
    });
    return { turn };
  }

  // ── 节点 2：决策（纯程序：路由 + 记账） ──
  function decide(state: CSStateType): Partial<CSStateType> {
    const turn = state.turn!;
    const has = (i: string) => turn.intents.includes(i as never);
    const awaiting = state.awaiting === "order_id";
    // ★ 写操作确认门：只有"正在等确认 + 有待执行操作"时，confirm_write 才有意义
    const writeConfirmPending =
      state.awaiting === "write_confirm" && !!state.pendingWrite;

    const lastHuman = [...state.messages]
      .reverse()
      .find((m) => m.getType() === "human");
    const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
    const hasValidOrderId = ORDER_EXTRACT_REGEX.test(lastText);

    let action: ActionType;
    if (has("cancel")) action = "cancel";
    else if (has("handoff")) action = "handoff";
    else if (writeConfirmPending && has("confirm_write")) action = "execute_write"; // ★ 闸2：确认才执行
    else if (has("write_request")) action = "write_confirm"; 
    else if (
      state.awaiting === "order_id" &&
      state.writeIntent &&
      hasValidOrderId
    ) action = "write_confirm";                     // ★ 闸1：写请求不进 agentLoop
    else if (has("needs_tools")) action = "use_tools";
    else if (hasValidOrderId) action = "query_order";
    else if (has("provide_order_id")) action = "query_order";
    else if (has("capabilities")) action = "introduce_capabilities";
    else if (has("unsupported")) action = "honest_decline";
    else if (has("frustrated")) action = "apologize";
    else if (has("query_order") || has("continue_order")) {
      action = awaiting ? "help_order" : "ask_order";
    } else if (has("order_help")) action = "help_order";
    else if (has("new_question")) action = "answer_new";
    else if (has("greeting")) action = "chat";
    else action = "clarify";

    return {
      action,
      clarifyRounds: action === "clarify" ? state.clarifyRounds : 0,
      offTopicCount: action === "answer_new" ? state.offTopicCount : 0,
      frustratedCount: action === "apologize" ? state.frustratedCount : 0,
      declineCount: action === "honest_decline" ? state.declineCount : 0,
    };
  }

  // ── 行为节点 ──
  async function askOrder(state: CSStateType): Promise<Partial<CSStateType>> {
    const rounds = state.askRounds + 1;
    const instruction =
      rounds >= CONFIG.maxAskRounds
        ? "用户多次未能提供订单号。告知可以在App'我的订单'页或下单短信中查找；如果还是找不到，说明可以稍后再试。"
        : `用户想查询订单，但还没有提供完整有效的订单号（用户大意：${state.turn?.summary}）。请用户提供订单号（ORD- 加 6 位数字，如 ORD-123456）。
注意：本轮系统没有执行任何订单查询，禁止描述、引用或暗示任何查询结果或订单状态。`;
    const reply = await brain.compose(dialogue(state.messages), instruction, {});
    return {
      messages: [new AIMessage(reply)],
      awaiting: "order_id",
      queryPaused: false,
      askRounds: rounds,
    };
  }

  async function helpOrder(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      `用户在订单号上遇到困难（用户原话大意：${state.turn?.summary}）。给出查找指引，并温和询问是否还需要继续查询。`,
      { 查找指引: "购物平台'我的订单'页面、下单成功短信", ...recentAiFacts(state.messages) }
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: "order_id",
      askRounds: state.askRounds,
    };
  }

  async function queryOrder(state: CSStateType): Promise<Partial<CSStateType>> {
    const turn = state.turn!;
    const lastHuman = [...state.messages]
      .reverse()
      .find((m) => m.getType() === "human");
    const text = typeof lastHuman?.content === "string" ? lastHuman.content : "";
    const orderId =
      ORDER_EXTRACT_REGEX.exec(text)?.[0] ??
      (turn.orderIdCandidate && ORDER_FORMAT_REGEX.test(turn.orderIdCandidate)
        ? turn.orderIdCandidate
        : null);

    if (!orderId) {
      const reply = await brain.compose(
        dialogue(state.messages),
        `用户似乎提供了订单号但格式不对（原文：${turn.orderIdCandidate ?? "无"}）。告知需要完整订单号（ORD- 加 6 位数字），请核对后重新发送。`,
        {}
      );
      return { messages: [new AIMessage(reply)], awaiting: state.awaiting };
    }

    const result = await brain.findOrder(orderId);
    const facts: Record<string, string> = { 订单号: result.orderId };
    let instruction: string;
    switch (result.status) {
      case "found":
        facts["订单状态"] = result.orderStatus!;
        facts["更新时间"] = result.updatedAt!;
        instruction = "告知用户订单查询结果。只陈述给出的状态和时间，不要推测后续物流节点或送达时间。";
        break;
      case "not_found":
        instruction = "告知未找到该订单，请用户核对订单号是否正确。不要猜测原因。";
        break;
      case "forbidden":
        instruction = "告知该订单无法为当前账号查询（权限限制），建议核对是否本人订单。不要透露订单任何信息。";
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
    };
  }

  async function answerNew(state: CSStateType): Promise<Partial<CSStateType>> {
    // ★ 修正：awaiting 现在可能是 "write_confirm"，不能硬编码 "order_id"，原样保留
    const wasWaiting = state.awaiting !== null;
    const count = wasWaiting ? state.offTopicCount + 1 : 0;
    let instruction: string;
    if (!wasWaiting) {
      instruction = "回应用户的新问题。不知道或做不到的事如实说明，不承诺时效、赔付、退货资格等无法确认的事。";
    } else if (count <= CONFIG.maxPullBack) {
      instruction = "用户换了话题，先回答/回应新问题（不知道就如实说），最后用一句话提醒还有待确认的操作或查询。";
    } else {
      instruction = "用户已连续多次换话题。只回应新问题，不要再主动提之前的操作；语气自然，不表现出不耐烦。";
    }
    const reply = await brain.compose(
      dialogue(state.messages),
      instruction,
      recentAiFacts(state.messages) ?? {}
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: wasWaiting ? state.awaiting : null, // ★ pendingWrite 原样保留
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

  /** 取消：清空一切等待态（含待确认写操作） */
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
      pendingWrite: null, // ★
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
      pendingWrite: null, // ★
    };
  }

  async function chat(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "回应用户的寒暄，简短友好，可顺势询问需要什么帮助。",
      recentAiFacts(state.messages) ?? {}
    );
    return { messages: [new AIMessage(reply)] };
  }

  async function clarify(state: CSStateType): Promise<Partial<CSStateType>> {
    const rounds = state.clarifyRounds + 1;
    let instruction: string;
    if (rounds === 1) {
      instruction = "没能理解用户的意思。友好地请用户具体说明需求（如查订单、咨询问题）。";
    } else if (rounds === 2) {
      instruction =
        "再次没能理解用户。这次不要笼统追问，改为列出选项：'您可以：1) 发送订单号查询订单状态；2) 描述您遇到的售后问题'。";
    } else {
      instruction =
        "多次未能理解用户。停止追问，礼貌说明暂时无法定位需求，欢迎用户稍后换种说法再来，不再输出新的问题。";
    }
    const reply = await brain.compose(
      dialogue(state.messages),
      instruction,
      recentAiFacts(state.messages) ?? {}
    );
    return { messages: [new AIMessage(reply)], clarifyRounds: rounds };
  }

  async function honestDecline(state: CSStateType): Promise<Partial<CSStateType>> {
    const n = state.declineCount + 1;
    const instruction =
      n >= CONFIG.maxDecline
        ? `用户再次请求系统做不到的事（大意：${state.turn?.summary}）。简短说明办不到即可，不要再推销订单查询功能。`
        : `用户请求的事超出系统能力（大意：${state.turn?.summary}）。诚实说明办不到，不找借口、不假装可以；然后给出系统实际能提供的帮助（如提供订单号查询状态）。`;
    const reply = await brain.compose(dialogue(state.messages), instruction, {
      系统能力:
        "根据订单号查询订单状态/物流轨迹；查询退换货政策；提交退货申请、修改收货地址（需确认后执行）；一般咨询解答（不承诺时效、赔付、退货资格）",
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

  /** 读工具通道（loop 收在节点内部；不写 orderResult） */
  async function useTools(state: CSStateType): Promise<Partial<CSStateType>> {
    const newMsgs = await brain.agentLoop(state.messages, ALL_READ_TOOLS); // ★ 只传读注册表
    return {
      messages: newMsgs,
      awaiting: null,
      queryPaused: false,
      askRounds: 0,
      pendingWrite: null,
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
    const plan = await brain.planWrite(dialogue(state.messages), ctx);

    if (!plan) {
      // LLM 在 understand 阶段误判了写请求：按普通应答处理，不执行任何东西
      const reply = await brain.compose(
        dialogue(state.messages),
        `系统复核后判断暂时无法办理该操作（用户大意：${state.turn?.summary}）。正常回应用户；如果用户是想退单/改地址但订单号无效，告知正确格式（ORD-加6位数字）并说明提供后可为其办理。禁止声称执行了任何操作；系统能力以下面的清单为唯一依据，禁止声称系统不具备清单中的能力。`,
        {
          // 系统能力: "可代办：提交退货申请、修改收货地址（需有效订单号 ORD-加6位数字，用户确认后执行）；可查：订单状态、物流轨迹。指引用户：提供有效订单号即可继续。",
          系统能力: "可查：订单状态、物流（需订单号）；可代办：退单申请、修改地址。不包含账号查询/找回",
          账号找回路径: "通过平台 APP/网站的登录页'忘记密码'，用绑定的手机号或邮箱找回；若绑定信息也丢失，需通过平台官方人工客服申诉（本系统人工通道尚未接入）",
        }
      );
      return { 
        messages: [new AIMessage(reply)], 
        awaiting: "order_id", 
        askRounds: state.askRounds + 1,
      };
    }

    const tool = ALL_WRITE_TOOLS.find((t) => t.name === plan.toolName);
    if (!tool) {
      audit("write_plan_rejected", { reason: "unknown_tool", toolName: plan.toolName });
      const reply = await brain.compose(
        dialogue(state.messages),
        "用户请求的操作系统暂不支持。如实说明，不要声称已处理。",
        {}
      );
      return { messages: [new AIMessage(reply)], awaiting: null, pendingWrite: null };
    }

    // ★ 程序侧参数校验：不合法的参数不进确认门（不能让用户去"确认"一个执行必失败的操作）
    const parsed = tool.schema.safeParse(plan.args);
    if (!parsed.success) {
      audit("write_plan_rejected", {
        reason: "invalid_args",
        toolName: plan.toolName,
        issues: parsed.error.issues.map((i) => i.message),
      });
      const reply = await brain.compose(
        dialogue(state.messages),
        `要办理该操作还缺信息（操作大意：${plan.summary}）。请用户补全：${parsed.error.issues
          .map((i) => i.path.join("."))
          .join("、")}。
注意：本轮只是格式校验未通过，系统没有执行任何订单查询——禁止说'查不到''系统里没有'这类暗示查询结果的话。禁止声称已提交任何申请；也不要预承诺一定能办理成功。`,
        {
          系统能力: "可代办：提交退货申请、修改收货地址（需有效订单号 ORD-加6位数字，用户确认后执行）；可查：订单状态、物流轨迹。指引用户：提供有效订单号即可继续。",
        }
      );
      return { 
        messages: [new AIMessage(reply)], 
        awaiting: "order_id", 
        askRounds: state.askRounds + 1,
        pendingWrite: null,
        writeIntent: {toolName: plan.toolName },
      };
    }

    const pending = {
      id: randomUUID(), // ★ 幂等键在此诞生
      toolName: tool.name,
      args: parsed.data as Record<string, unknown>,
      summary: plan.summary,
      createdAt: new Date().toISOString(),
    };
    audit("write_pending", { id: pending.id, toolName: pending.toolName, args: pending.args });

    const reply = await brain.compose(
      dialogue(state.messages),
      `请用户确认写操作："${plan.summary}"。明确说明：回复"确认"后系统才会执行，回复"取消"则放弃。禁止声称已执行或已受理。`,
      { 操作内容: plan.summary }
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: "write_confirm",
      pendingWrite: pending,
      queryPaused: false,
      askRounds: 0,
      writeIntent: null,
    };
  }

  /** ★ 闸 2 + 可靠性：只在确认后执行；幂等键去重；回执写回 state */
  async function executeWrite(state: CSStateType): Promise<Partial<CSStateType>> {
    const pending = state.pendingWrite;
    // 双保险：没有待执行操作（或不是确认态）却进了本节点 → 拒绝执行
    if (!pending || state.awaiting !== "write_confirm") {
      audit("write_rejected", { reason: "no_pending" });
      const reply = await brain.compose(
        dialogue(state.messages),
        "用户说要确认，但当前没有待确认的操作。如实说明，不要执行任何操作。",
        {}
      );
      return { messages: [new AIMessage(reply)], awaiting: null, pendingWrite: null };
    }

    const tool = ALL_WRITE_TOOLS.find((t) => t.name === pending.toolName);
    if (!tool) {
      audit("write_rejected", { reason: "unknown_tool", id: pending.id });
      const reply = await brain.compose(
        dialogue(state.messages),
        "待执行的操作已不可用。如实说明操作未执行，请用户重新描述需求。",
        {}
      );
      return { messages: [new AIMessage(reply)], awaiting: null, pendingWrite: null };
    }

    // ★ 幂等执行：pending.id 全生命周期唯一，重跑/重发不会重复提交
    const result = await executeWriteIdempotent(pending.id, () => tool.run(pending.args));
    audit("write_executed", {
      id: pending.id, toolName: pending.toolName,
      status: result.status, receiptId: result.receiptId, deduped: result.deduped,
    });

    const receipt = {
      receiptId: result.receiptId,
      toolName: pending.toolName,
      status: result.status,
      orderId: result.orderId,
      finishedAt: result.finishedAt,
      deduped: result.deduped,
    };

    const reply = await brain.compose(
      dialogue(state.messages),
      result.status === "submitted"
        ? "告知用户操作已受理，引用回执信息。不要额外承诺审核结果或到账时间。"
        : "告知用户操作未能提交及原因，不要编造其他失败理由，不要声称已提交。",
      {
        回执:
          result.status === "submitted"
            ? `受理号 ${result.receiptId}，状态：已受理${result.detail ? `（${result.detail}）` : ""}`
            : `未受理：${result.detail ?? "系统限制"}`,
      }
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: null,
      pendingWrite: null, // ★ 执行完即清，确认门关闭
      writeReceipt: receipt, // ★ 回执写回 state，供后续轮次引用
    };
  }

  return {
    understand, decide, askOrder, helpOrder, queryOrder, answerNew,
    resumeOrder, cancel, handoff, chat, clarify, honestDecline, apologize,
    introduceCapabilities, useTools,
    writeConfirm, executeWrite, // ★
  };
}
