import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { CONFIG, ORDER_FORMAT_REGEX, ORDER_EXTRACT_REGEX } from "./config";
import { dialogue, type BrainDeps } from "./brain";
import type { CSStateType, ActionType } from "./state";
import { ALL_READ_TOOLS } from "./tools";

/** 提取最近 2 条 AI 回复作为"已说过的话"事实，防跨轮机械重复（跳过工具中间消息） */
function recentAiFacts(
  messages: BaseMessage[]
): Record<string, string> | undefined {
  const recent = messages
    .filter(
      (m) => m.getType() === "ai" && !((m as AIMessage).tool_calls?.length)
    )
    .slice(-2)
    .map((m, i) => `${i + 1}) ${String(m.content)}`)
    .join("\n");
  return recent ? { "已经说过的话（不要重复）": recent } : undefined;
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

    // ★ 确定性护栏：消息里有合法订单号，直接查，不依赖 LLM 判 provide_order_id
    const lastHuman = [...state.messages]
      .reverse()
      .find((m) => m.getType() === "human");
    const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
    const hasValidOrderId = ORDER_EXTRACT_REGEX.test(lastText);

    let action: ActionType;
    if (has("cancel")) action = "cancel";
    else if (has("handoff")) action = "handoff";
    // ★ needs_tools 必须在正则护栏之前：物流查询往往带单号，要进工具通道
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

    // ★ 记账规则：各计数器只在自己的动作里保留，其他动作一律归零（use_tools 同理全归零）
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
    const reply = await brain.compose(dialogue(state.messages), instruction);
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
      {
        查找指引: "购物平台'我的订单'页面、下单成功短信",
        ...recentAiFacts(state.messages),
      }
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
        `用户似乎提供了订单号但格式不对（原文：${turn.orderIdCandidate ?? "无"}）。告知需要完整订单号（ORD- 加 6 位数字），请核对后重新发送。`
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
        instruction =
          "告知用户订单查询结果。只陈述给出的状态和时间，不要推测后续物流节点或送达时间。";
        break;
      case "not_found":
        instruction = "告知未找到该订单，请用户核对订单号是否正确。不要猜测原因。";
        break;
      case "forbidden":
        instruction =
          "告知该订单无法为当前账号查询（权限限制），建议核对是否本人订单。不要透露订单任何信息。";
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
    };
  }

  async function answerNew(state: CSStateType): Promise<Partial<CSStateType>> {
    const wasWaiting = state.awaiting === "order_id";
    const count = wasWaiting ? state.offTopicCount + 1 : 0;
    let instruction: string;
    if (!wasWaiting) {
      instruction =
        "回应用户的新问题。不知道或做不到的事如实说明，不承诺时效、赔付、退货资格等无法确认的事。";
    } else if (count <= CONFIG.maxPullBack) {
      instruction =
        "用户换了话题，先回答/回应新问题（不知道就如实说），最后用一句话询问是否还需要继续查询订单。";
    } else {
      instruction =
        "用户已连续多次换话题。只回应新问题，不要再主动提订单查询；语气自然，不表现出不耐烦。";
    }
    const reply = await brain.compose(
      dialogue(state.messages),
      instruction,
      recentAiFacts(state.messages)
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: wasWaiting ? "order_id" : null,
      queryPaused: wasWaiting,
      offTopicCount: count,
    };
  }

  async function resumeOrder(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "用户表示继续查询订单。请用户提供订单号。"
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: "order_id",
      queryPaused: false,
    };
  }

  /** 取消：区分"取消查询"与"纯告别"——有流程在跑才说"已停止" */
  async function cancel(state: CSStateType): Promise<Partial<CSStateType>> {
    const hasFlow = state.awaiting === "order_id" || state.queryPaused;
    const reply = await brain.compose(
      dialogue(state.messages),
      hasFlow
        ? "用户取消了查询。简短确认已停止，欢迎随时再来。不要追问任何信息。"
        : "用户在告别或表示不想继续对话。简短友好地道别，不追问、不推销任何功能。"
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: null,
      queryPaused: false,
      askRounds: 0,
    };
  }

  async function handoff(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "用户希望转人工。诚实说明：人工服务尚未接入，当前无法转接；表达歉意，说明可继续尝试自助服务。禁止说'正在为您转接'。"
    );
    return {
      messages: [new AIMessage(reply)],
      awaiting: null,
      queryPaused: false,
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
      recentAiFacts(state.messages)
    );
    return { messages: [new AIMessage(reply)], clarifyRounds: rounds };
  }

  /** 能力拒绝：第 maxDecline 次起不再重复推销功能 */
  async function honestDecline(
    state: CSStateType
  ): Promise<Partial<CSStateType>> {
    const n = state.declineCount + 1;
    const instruction =
      n >= CONFIG.maxDecline
        ? `用户再次请求系统做不到的事（大意：${state.turn?.summary}）。简短说明办不到即可，不要再推销订单查询功能。`
        : `用户请求的事超出系统能力（大意：${state.turn?.summary}）。诚实说明办不到，不找借口、不假装可以；然后给出系统实际能提供的帮助（如提供订单号查询状态）。`;
    const reply = await brain.compose(dialogue(state.messages), instruction, {
      系统能力:
        "根据订单号查询订单状态/物流轨迹；查询退换货政策；一般咨询解答（不承诺时效、赔付、退货资格）",
    });
    return { messages: [new AIMessage(reply)], declineCount: n };
  }

  /** 不满：第 maxFrustrated 次起收口，不再推销功能 */
  async function apologize(state: CSStateType): Promise<Partial<CSStateType>> {
    const n = state.frustratedCount + 1;
    const instruction =
      n >= CONFIG.maxFrustrated
        ? "用户已连续多次表达不满。停止解释、不再推销任何功能，用一两句话礼貌收尾。"
        : "用户对服务表达了不满。不辩解、不还嘴、不过度道歉；简短承认能力有限，说明只能根据订单号被动查询当前状态。禁止说'帮您盯着''有更新通知您'等暗示主动跟踪或推送的话。";
    const reply = await brain.compose(dialogue(state.messages), instruction);
    return { messages: [new AIMessage(reply)], frustratedCount: n };
  }

  /** 介绍系统能力（内容来自固定清单，零编造风险；★ 清单已含新工具） */
  async function introduceCapabilities(
    state: CSStateType
  ): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "用户询问你能做什么。基于以下能力清单如实介绍，不要夸大。",
      {
        能力清单:
          "支持：1) 根据订单号查询订单状态；2) 根据订单号查询物流轨迹；3) 查询退换货政策；4) 一般咨询解答。暂不支持：查天气、联系配送员、修改配送信息、查库存、列出全部订单、代办退单、转人工。",
      }
    );
    return { messages: [new AIMessage(reply)] };
  }

  /** ★ 新节点：工具通道（loop 收在节点内部；不写 orderResult——它保持"确定性查询"语义） */
  async function useTools(state: CSStateType): Promise<Partial<CSStateType>> {
    const newMsgs = await brain.agentLoop(state.messages, ALL_READ_TOOLS);
    return {
      messages: newMsgs,
      awaiting: null,
      queryPaused: false,
      askRounds: 0,
    };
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
    useTools,
  };
}
