import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { randomUUID } from "node:crypto";
import { CONFIG, ORDER_FORMAT_REGEX, ORDER_EXTRACT_REGEX } from "./config";
import { dialogue, type BrainDeps, type UnderstandContext } from "./brain";
import type { CSStateType, ActionType } from "./state";
import { executeWriteIdempotent } from "./write-repository";
import { audit } from "./audit";
import { ALL_READ_TOOLS, ALL_WRITE_TOOLS, ineligibleReason } from "./tools";
import { missingSlots, propagateSharedSlots, fillMissingSlots } from "./slots";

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
  async function understand(state: CSStateType): Promise<Partial<CSStateType>> {
    const turn = await brain.understand(state.messages, {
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
  function decide(state: CSStateType): Partial<CSStateType> {
    const turn = state.turn!;
    const has = (i: string) => turn.intents.includes(i as never);
    const awaiting = state.awaiting === "order_id";
    // ★ 写操作确认门：只有"正在等确认 + 有待执行操作"时，confirm_write 才有意义
    const writeConfirmPending = state.awaiting === "write_confirm" && !!state.pendingWrite;
    const lastHuman = [...state.messages]
      .reverse()
      .find((m) => m.getType() === "human");
    const lastText = typeof lastHuman?.content === "string" ? lastHuman.content : "";
    const hasValidOrderId = ORDER_EXTRACT_REGEX.test(lastText);
    const candidates = state.turn?.slotCandidates ?? {};
    const hasCandidates = Object.keys(candidates).length > 0;
    // ★ C：程序侧识别"裸确认"——不依赖 understand 是否产出 confirm_write
    // （awaiting=order_id 时 understand 的系统状态描述不提确认，LLM 可能不产 confirm_write）
    const bareConfirm = /^\s*(好的?|嗯|行)?\s*(确认|确定|可以|没问题)[吧哦的]?[。！!～~]*\s*$/.test(lastText);
    let action: ActionType;
    if (has("cancel")) action = "cancel";
    else if (has("handoff")) action = "handoff";
    else if (writeConfirmPending && has("confirm_write")) action = "execute_write"; // ★ 闸2：确认才执行
    // ★ C：补槽阶段说"确认"——确认门还没开：接住并重申还缺什么，不落 clarify
    else if (
      (state.awaiting === "order_id" || state.awaiting === "slot") &&
      state.writeIntent &&
      (has("confirm_write") || bareConfirm)
    ) {
      action = "ask_slot";
    } else if (has("write_request")) action = "write_confirm";
    else if (state.awaiting === "order_id" && state.writeIntent && hasValidOrderId) action = "fill_slot"; // ★ 不再重规划
    else if (state.awaiting === "slot" && (hasCandidates || hasValidOrderId)) action = "fill_slot";
    else if (state.awaiting === "slot") action = "ask_slot";
    else if (has("needs_tools")) action = "use_tools";
    else if (hasValidOrderId) action = "query_order";
    else if (has("provide_order_id")) action = "query_order";
    else if (has("capabilities")) action = "introduce_capabilities";
    else if (has("unsupported")) action = "honest_decline";
    else if (has("frustrated")) action = "apologize";
    else if (has("account_recovery")) action = "account_recovery"; // ★ 放 order_help 前（更具体的赢）
    // ★ L4：用户问"那个订单怎么样了"——本轮没给单号，但会话内出现过单号 → 直接查。
    // 红线：只兜查询路由，写路径永远不走槽记忆喂单
    else if (
      (has("query_order") || has("continue_order")) &&
      !awaiting &&
      typeof state.rememberedSlots?.orderId === "string"
    ) {
      action = "query_order";
    } else if (has("query_order") || has("continue_order")) {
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
    const lastHuman = [...state.messages]
      .reverse()
      .find((m) => m.getType() === "human");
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
      return {
        messages: [new AIMessage(reply)],
        awaiting: state.awaiting,
      };
    }
    const result = await brain.findOrder(orderId);
    // ★ 修复：订单号用上面提取的 orderId（一定存在），不碰 result.orderId——
    // not_found/forbidden/error 分支上没有这个字段，旧代码其实一直在静默取 undefined
    const facts: Record<string, string> = { 订单号: orderId };
    if (orderFromMemory) facts["订单号来源"] = "会话内用户最近一次提供的订单号（本轮未指明，按最近一次查询）";
    let instruction: string;
    switch (result.status) {
      case "found":
        // 这一支里 TS 已收窄为 found 类型，orderStatus/updatedAt 访问是安全的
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
    const reply = await brain.compose(
      dialogue(state.messages),
      instruction,
      recentAiFacts(state.messages)
    );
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
    return {
      messages: [new AIMessage(reply)],
      awaiting: "order_id",
      queryPaused: false,
    };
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
        "再次没能理解用户。这次不要笼统追问，改为列出选项：'您可以：1) 发送订单号查询订单状态；2) 描述您遇到的售后问题'。" + guard;
    else
      instruction =
        "多次未能理解用户。停止追问，礼貌说明暂时无法定位需求，欢迎用户稍后换种说法再来，不再输出新的问题。" + guard;
    // ★ L3：clarify 走 sessionFacts——操作账本随行，用户问"我刚才的退货提交了吗"时 LLM 有事实可依
    const reply = await brain.compose(
      dialogue(state.messages),
      instruction,
      sessionFacts(state, recentAiFacts(state.messages))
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

  /** ★ 账号找回：understand 判 account_recovery 时走这里（不能依赖"先登录"） */
  async function accountRecovery(state: CSStateType): Promise<Partial<CSStateType>> {
    const reply = await brain.compose(
      dialogue(state.messages),
      "用户忘记/找不回登录账号。如实告知：账号找回不在本系统可代办范围内，给出现实可行的自助路径，不要编造系统功能。注意：指引不能依赖'先登录'（用户正登不上）。",
      {
        系统能力: "可查：订单状态、物流（需订单号）；可代办：退单申请、修改地址。不包含账号查询/找回",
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
      // 非写请求（原 plan 为 null 的分支，原样保留）
      const given = withHelpGiven(state);
      const reply = await brain.compose(
        dialogue(state.messages),
        `根据"处境卡"回应用户：如果用户是想退单/改地址但订单号无效，说明提供有效订单号后即可办理。
红线：禁止声称执行了任何操作；系统能力以事实为准；本轮没有执行任何查询，禁止说'查不到'。`,
        {
          ...askSituationFacts(state),
          系统能力:
            "可代办：提交退货申请、修改收货地址（需有效订单号，用户确认后执行）；可查：订单状态、物流轨迹",
        }
      );
      return {
        messages: [new AIMessage(reply)],
        action: "ask_order",
        awaiting: "order_id",
        askRounds: state.askRounds + 1,
        helpGiven: given,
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
    // 缺槽 → 槽位等待态（只缺 orderId 时沿用 order_id 语义，向后兼容旧台阶）
    const onlyOrderId = missing.length === 1 && missing[0] === "orderId";
    const reply = await brain.compose(
      dialogue(state.messages),
      `根据"处境卡"接住用户上一句话：请用户提供缺少的信息（${missing.join("、")}）。
红线：本轮没有执行任何查询或操作，禁止暗示结果；不要预承诺能办成。
★ 确认环节尚未开启——禁止请用户"回复确认"，确认请求只能由系统的确认环节发出；本轮只做一件事：要缺的信息。`,
      {
        ...askSituationFacts(state, { goal: first.summary, missing }),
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
      writeIntent: adv.writeIntent ?? null, // ★ 显式取值（修 Cannot find name：不能简写）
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
        const reply = await brain.compose(dialogue(state.messages), instruction, { 订单号: argOrderId });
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
    const reply = await brain.compose(
      dialogue(state.messages),
      `请用户确认写操作："${plan.summary}"。明确说明：回复"确认"后系统才会执行，回复"取消"则放弃。禁止声称已执行或已受理。
★ 只确认"操作内容"这一项——禁止提及、列举或暗示用户本轮提到的其他请求（队列中的其他操作会各自单独确认）。`,
      { 操作内容: plan.summary }
    );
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
    const desc = ALL_WRITE_TOOLS.find((t) => t.name === toolName)?.description ?? "";
    const reply = await brain.compose(
      dialogue(state.messages),
      invalid
        ? `用户提供的部分信息格式不正确（涉及：${missing.join("、")}）。说明需要的格式（如订单号是 ORD- 加 6 位数字），请核对后重新发送。红线：本轮没有执行任何操作，禁止暗示查询结果或已提交。`
        : `根据"处境卡"接住用户上一句话：还差 ${missing.join("、")}，请用户补充。红线：本轮没有执行任何查询或操作，禁止暗示结果；不要预承诺能办成。
★ 确认环节尚未开启——禁止请用户"回复确认"，确认请求只能由系统的确认环节发出；本轮只做一件事：要缺的信息。`,
      { ...askSituationFacts(state, { goal: `办理${desc}`, missing }) }
    );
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
  };
}
