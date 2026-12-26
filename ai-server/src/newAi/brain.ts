import { AIMessage, SystemMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import type { StructuredTool } from "@langchain/core/tools";
import type { ChatOpenAI } from "@langchain/openai";
import { z } from "zod";
import { CONFIG } from "./config";
import type { TurnUnderstandingType, WriteReceipt } from "./state";
import { type OrderResult } from "./order-repository";
import { ALL_WRITE_TOOLS } from "./tools";

let llmCallCounter = 0;
export function resetLlmCounter() { llmCallCounter = 0; }
export function getLlmCalls() { return llmCallCounter; }


/** 传给大脑的"账本"：程序只记账，大脑拿到账本自己决定怎么表达 */
export interface UnderstandContext {
  writeReceipt?: WriteReceipt | null;
  awaiting: "order_id" | "write_confirm" | "slot" | null;
  missingSlots?: string[]; // 缺哪些槽
  queryPaused: boolean;
  clarifyRounds: number;
  offTopicCount: number;
  frustratedCount: number;
  declineCount: number;
}

/** ★ 写操作计划：LLM 只产出"想做什么"，执行权不在它手里 */
export type WritePlan = { toolName: string; args: Record<string, unknown>; summary: string };

export interface BrainDeps {
  understand: (history: BaseMessage[], ctx: UnderstandContext) => Promise<TurnUnderstandingType>;
  compose: (
    history: BaseMessage[],
    instruction: string,
    facts: Record<string, string>,
    opts?: { maxLength?: number }
  ) => Promise<string>;
  findOrder: (orderId: string) => Promise<OrderResult>;
  agentLoop: (history: BaseMessage[], tools: StructuredTool[]) => Promise<BaseMessage[]>;
  /** ★ 规划写操作（只规划不执行）；不是写请求返回空数组 */
  planWrite: (history: BaseMessage[], ctx: UnderstandContext) => Promise<WritePlan[]>;
}

const RECENT_TURNS = 6; // 保留最近 6 轮（human+ai 共 12 条）原文

/** ★ 上下文管道1：近期原文 + 更早历史的省略声明。
 * 摘要程序生成不走 LLM——零成本、零幻觉；细节不进摘要，细节由 facts 承载 */
export function dialogue(messages: BaseMessage[]): BaseMessage[] {
  const keep = RECENT_TURNS * 2;
  if (messages.length <= keep) return messages;
  let start = messages.length - keep;
  while (start < messages.length && messages[start].getType() !== "human") start++;
  const recent = messages.slice(start);
  const older = messages.slice(0, start);
  const humanTurns = older.filter((m) => m.getType() === "human").length;
  return [
    new SystemMessage(
      `【会话摘要】更早还有 ${humanTurns} 轮对话，原文已省略。禁止凭印象复述被省略的内容；如需引用更早的操作结果，以下方"操作记录"事实为准。`
    ),
    ...recent,
  ];
}

// ★ 能力清单是 understand / planWrite / compose factBlock / honestDecline 的唯一事实来源。
// 维护纪律：新功能上线 = 本清单正例 + 负例 + DECLINE_PATHS 三处同步（能力扩张三动作）。
// ★ 关怀券不进公开清单：它是挽留场景的系统主动提议（retain 节点发起），
// 用户接受提议后的领券由 UNDERSTAND 规则 16 路由，不依赖本清单宣传。
const CAPABILITIES = `系统当前能力（除此之外一律无法提供）：
- 售前：商品搜索与推荐、使用场景匹配、讲解当前促销活动（库存与最终价格以商品页/结算页为准）
- 售中：购买顾虑解答（质量/发货/尺寸）、政策讲解
- 订单查询/物流轨迹、退换政策
- 提交退货申请、提交退款申请、修改收货地址、登记投诉（写操作：确认后执行）
系统做不到：核实扣款、裁决投诉、查退款进度、催促处理时效、查库存、转人工、列全部订单、查天气、改配送时间`;

// ★ 修 P1：清除了规则 15 尾部误写在模板字符串内的 "// ★ 修" 注释——
// 模板字符串里的 // 不是注释，是会发给 LLM 的正文
// ★ 修 P2：规则 11 的槽键 category → product_category，与投诉的 category 枚举解耦
//（槽记忆是会话级的，同键会串：投诉后推荐商品会拿"扣款争议"当搜索关键词）
const UNDERSTAND_PROMPT = `你是客服系统的意图理解模块。根据对话历史和当前系统状态，理解用户最新一条消息的意图。

关键原则：
0. 系统状态显示"正在等待用户确认写操作"时，优先判断本轮是否是对该确认的答复：
   肯定（确认/确定/好的/可以/是/执行吧）→ confirm_write；否定（算了/不要了/取消/不确认）→ cancel。
   与确认无关的话才按其他原则判断。
1. 用户意图会随时变化。本轮可能同时包含多个意图，全部列出，主意图在前。
2. "找不到订单号""忘了单号""订单号丢了"等订单号困难统一归为 order_help。
2.5 "忘记账号/找回账号/登录不了/换手机号了登不上" → account_recovery
   （区别于 order_help：order_help 是"找不到订单号"；account_recovery 是"找不回登录账号"）。
3. 用户给出订单号（任何格式）时必须标 provide_order_id，原文放入 orderIdCandidate，不要改写。
   例："56546156165" → provide_order_id，orderIdCandidate="56546156165"。
4. 用户要求系统代办写操作时判 write_request。
   例："我要退单""帮我申请退货""帮我把地址改成XX" → write_request。
   仅咨询（"退单怎么操作""能退吗"）是 needs_tools，不是 write_request。
4.5 用户消息包含写操作所需的具体参数（订单号、新地址等）时，同时抽取到 slotCandidates
   （键用参数名，如 newAddress），值取原文，不要改写。
5. 用户请求系统做不到的事（见能力清单）时判 unsupported。
   例："我有多少订单" → unsupported。
6. 需要物流轨迹、退换货政策、发票信息，或一句话组合多个查询时判 needs_tools。
   例："ORD-123456的快递到哪了" → needs_tools（含单号也标）；"退货政策是什么" → needs_tools。
   纯查订单状态（"订单到了吗"）不标 needs_tools。
7. 用户表达不满、失望、讽刺或辱骂时判 frustrated；语气强硬地提出要求也算 frustrated。
8. 用户询问"你能做什么/会什么"时判 capabilities。
9. 只有真正无法判断（如无意义乱码）时才用 unclear。
10. 只输出结构化结果，不生成回复。
11. 用户想购买商品或求推荐 → product_recommend；同时抽取预算/品类/使用场景到 slotCandidates
   （键：budget_max、product_category、scenario，值取原文）。
   例："预算300以内想买个耳机" → product_recommend + slotCandidates{budget_max:"300",product_category:"耳机"}。
12. 用户描述使用场景或痛点求产品（"程序员手腕疼""熬夜盯屏"）→ scenario_match；场景描述放 slotCandidates.scenario。
13. 用户购买犹豫（太贵/再想想/算了/有优惠吗）→ hesitant。
14. 用户担心质量/发货/尺寸（不针对已下单的物流追踪）→ worry。
15. 用户强烈失望、要全部退款、再也不来了 → churn_risk。
    ★ "投诉"不再一律判 churn_risk：明确要求"提交/登记投诉"→ 按规则 17 判 write_request；
    纯情绪宣泄的"投诉你"仍 → churn_risk。
16. 用户要求系统发放/领取关怀券、优惠券补偿 → write_request（不是 hesitant）。
17. "我要退款/帮我申请退款" → write_request（submit_refund_request），
    退款原因抽到 slotCandidates.reason；
    "退款到账了吗/退款进度" → unsupported（支付侧数据，查不了）；
    "退单/退货" → 仍是 submit_return_request（退货流程含退款）；
    "我要投诉/帮我投诉/登记投诉" → write_request（submit_complaint），
    投诉内容抽到 slotCandidates.detail。说"我被扣了两笔"这类扣款争议 → category="扣款争议"。
18. 结合历史和最近操作回执理解指代和追问，即使中间换过话题。用户在询问已登记操作的内容、关联对象或判断依据时标记 receipt_question。
    区分对登记内容的追问、要求重新查询和要求发起新操作。仅提及订单号不代表要查询物流。历史查单不能证明投诉关联，也不能证明扣款事实。
${CAPABILITIES}`;

export function createRealBrain(llm: ChatOpenAI): BrainDeps {
  const understander = llm.withStructuredOutput(
    z.object({
      intents: z.array(z.string()),
      orderIdCandidate: z.string().optional(),
      summary: z.string(),
      slotCandidates: z.record(z.string(), z.string()).optional(),
    })
  );

  const ALLOWED_INTENTS = new Set([
    "query_order",
    "provide_order_id",
    "order_help",
    "new_question",
    "receipt_question",
    "continue_order",
    "cancel",
    "handoff",
    "greeting",
    "unsupported",
    "frustrated",
    "capabilities",
    "needs_tools",
    "write_request",
    "confirm_write",
    "account_recovery",
    "unclear",
    "product_recommend",
    "scenario_match",
    "hesitant",
    "worry",
    "churn_risk",
  ]);

  const WRITE_TOOL_NAMES = new Set(ALL_WRITE_TOOLS.map((t) => t.name));

  return {
    async understand(history, ctx) {
      const stateDesc = !ctx.awaiting
        ? "系统状态：无进行中的查询。"
        : ctx.awaiting === "slot"
        ? `系统状态：正在等待用户补充信息以办理写操作（缺少：${(ctx.missingSlots ?? []).join("、")}）。用户本轮若提供了缺少的信息，抽取到 slotCandidates。`
        : ctx.awaiting === "write_confirm"
        ? "系统状态：正在等待用户确认一个写操作（用户本轮可能是在答复这个确认）。"
        : `系统状态：正在等待用户提供订单号（原查询${ctx.queryPaused ? "已暂停" : "进行中"}）。`;

      const counterDesc = `会话计数：连续未理解 ${ctx.clarifyRounds} 次；连续换话题 ${ctx.offTopicCount} 次；用户连续不满 ${ctx.frustratedCount} 次；能力外请求已被拒绝 ${ctx.declineCount} 次。`;

      llmCallCounter++;

      const result = (await understander.invoke([
        new SystemMessage(UNDERSTAND_PROMPT),
        new SystemMessage(stateDesc),
        new SystemMessage(counterDesc),
        ...(ctx.writeReceipt ? [new SystemMessage(`最近操作回执：${JSON.stringify(ctx.writeReceipt)}`)] : []),
        ...dialogue(history),
      ]));

      const intents = result.intents.filter((i) => ALLOWED_INTENTS.has(i));

      return {
        intents: (intents.length > 0 ? intents : ["unclear"]) as TurnUnderstandingType["intents"],
        orderIdCandidate: result.orderIdCandidate,
        summary: result.summary,
        slotCandidates: result.slotCandidates ?? {},
      };
    },

    async compose(history, instruction, facts, opts) {
      const factBlock = `
【可以引用的事实，只能使用这些内容，禁止编造其他事实】
- 系统能力（回答任何能力相关问题时以此为准）：${CAPABILITIES}
${Object.entries(facts).map(([k, v]) => `- ${k}: ${v}`).join("\n")}`;

      llmCallCounter++;

      const resp = await llm.invoke([
        new SystemMessage(
          `你是电商客服。根据指令生成一条简洁、自然的中文回复（不超过 ${opts?.maxLength ?? 100} 字）。

规则：
- 只能陈述"事实"区块给出的信息；没有给出的物流节点、时效、赔付、退货资格一律不做承诺。
- 不要重复"已经说过的话"区块中的原话。
- 不知道或做不到的事直接说明，不假装可以操作。超出业务范围的问题应明确说明。
- 工具返回 forbidden/无权访问时：只告知用户无权查询该订单（可建议核对是否本人订单或当前登录账号），禁止引用、推测或部分复述任何相关数据。
- 只有"事实"区块给出回执/受理号时才能声称操作已提交或已受理。${factBlock}`
        ),
        new SystemMessage(`本轮指令：${instruction}`),
        ...dialogue(history),
      ]);
      return typeof resp.content === "string" ? resp.content : String(resp.content);
    },

    findOrder: async (orderId) => {
      const { findOrder } = await import("./order-repository");
      return findOrder(orderId);
    },

    /** 工具循环：LLM 决定调什么工具，程序负责执行、兜底和封顶 */
//     async agentLoop(history, tools) {
//       const bound = llm.bindTools(tools);
//       const msgs: BaseMessage[] = [
//         // ★ 修 P1：清除了模板字符串内的 "// ★ 修：删病句"的是"" 注释——注释在代码里，字符串只留干净指令
//         new SystemMessage(
//           `你是电商客服工具助手。基于工具返回的数据回答。
// 规则：
// - 只陈述工具真实返回的内容，禁止编造工具没有返回的信息。
// - 工具执行失败就如实告知用户，同一工具不要重试超过一次。
// - 拿到结果后用简洁中文回复（不超过 80 字），不要复述工具原始 JSON。`
//         ),
//         ...history,
//       ];

//       for (let i = 0; i < CONFIG.maxToolSteps; i++) {
//         const ai = (await bound.invoke(msgs)) as AIMessage;
//         msgs.push(ai);
//         // ★ 修 P0：ai.s 不存在——原代码运行时永远 break，所有读工具静默失效
//         if (!ai.tool_calls?.length) break;
//         for (const tc of ai.tool_calls) {
//           const t = tools.find((x) => x.name === tc.name);
//           let out: string;
//           try {
//             if (!t) throw new Error(`未知工具：${tc.name}`);
//             out = String(await t.invoke(tc.args));
//           } catch (e) {
//             out = `工具执行失败：${e instanceof Error ? e.message : e}`;
//           }
//           // ★ 修 P0：ToolMessage 的键是 tool_call_id，不是 _id——
//           // _id 是消息自身标识，写错会导致 AIMessage/ToolMessage 配对断裂
//           msgs.push(new ToolMessage({ tool_call_id: tc.id!, content: out }));
//         }
//       }
//       return msgs.slice(1 + history.length);
//     },


        /** 工具循环：LLM 决定调什么工具，程序负责执行、兜底和封顶 */
    async agentLoop(history, tools) {
      const bound = llm.bindTools(tools);
      const msgs: BaseMessage[] = [
        new SystemMessage(
          `你是电商客服工具助手。基于工具返回的数据回答。
规则：
- 只陈述工具真实返回的内容，禁止编造工具没有返回的信息。
- 工具执行失败就如实告知用户，同一工具不要重试超过一次。
- 拿到结果后用简洁中文回复（不超过 80 字），不要复述工具原始 JSON。`
        ),
        ...history,
      ];
      for (let i = 0; i < CONFIG.maxToolSteps; i++) {
        llmCallCounter++; // ★ 计数放循环内：多轮工具调用计多次
        const ai = (await bound.invoke(msgs)) as AIMessage;
        msgs.push(ai);
        // ★ 修 P0：AIMessage 的字段是 tool_calls，不是 s——原代码运行时永远 break，所有读工具静默失效
        if (!ai.tool_calls?.length) break;
        for (const tc of ai.tool_calls) {
          const t = tools.find((x) => x.name === tc.name);
          let out: string;
          try {
            if (!t) throw new Error(`未知工具：${tc.name}`);
            out = String(await t.invoke(tc.args as Record<string, unknown>));
          } catch (e) {
            out = `工具执行失败：${e instanceof Error ? e.message : e}`;
          }
          // ★ 修 P0：ToolMessage 的键是 tool_call_id——写错会导致 AIMessage/ToolMessage 配对断裂
          msgs.push(new ToolMessage({ tool_call_id: tc.id!, content: out }));
        }
      }
      return msgs.slice(1 + history.length);
    },


    /** ★ 写操作规划：LLM 选工具、抽参数；程序后续校验参数、请求确认、执行 */
    async planWrite(history, _ctx) {
      const planner = llm.withStructuredOutput(
        z.object({
          plans: z.array(
            z.object({
              toolName: z.string().nullable(), // null = 识别为写请求但指不出工具 → 走过滤
              args: z.record(z.string(), z.unknown()),
              summary: z.string(),
            })
          ),
        })
      );

      llmCallCounter++;

      // ★ 修 P1：清除了模板字符串内的 "// ★ 新增：三义分流" 注释——规则直接作为正文存在
      // ★ 映射块精修：①收窄"有问题"（防"订单有问题"误归商品质量）②detail 划清多诉求边界
      // ③明示 category 禁留空（枚举槽留空会触发纯损耗的追问，"其他"永远安全）
      const result = (await planner.invoke([
        new SystemMessage(
          `你是写操作规划模块。判断用户最新消息是否在请求系统代办写操作。

可用写工具：
${ALL_WRITE_TOOLS.map((t) => `- ${t.name}：${t.description}`).join("\n")}

规则：
- 是写请求 → ★ 严格按用户表达的顺序列出全部计划（第一个计划对应用户说的第一件事，不要按工具类型重排、不要合并同类）。
  每个计划从用户话中抽取自己的参数（禁止编造；缺参数留空，不要猜）。
  例："退 ORD-123456，顺便退 ORD-654321，另外帮 ORD-654321 改地址" →
  plans[0]=submit_return_request{orderId:"ORD-123456"}
  plans[1]=submit_return_request{orderId:"ORD-654321"}
  plans[2]=change_address{orderId:"ORD-654321"}
  （顺序=用户表达顺序；同一订单不同操作的参数各归各）
  ★ 参数值必须原文抽取：用户话中出现的订单号、新地址等具体值，必须填入对应参数，
  禁止明明在话里却留空（例："地址改成望京路1号" → change_address 的 newAddress="望京路1号"）。
  只有用户话里确实没有的参数才留空。
  ★ 多个诉求时禁止把不同订单的参数混在一起；summary 一句话写清操作和关键参数。
- ★ 退货/退款/投诉三义分流："退单/退货/退掉" → submit_return_request；
  明确说"退款/退钱/退我钱" → submit_refund_request；
  "投诉/不满要登记" → submit_complaint。
  三者不互换——退货流程含退款，不要把退货改规划成退款申请。
- ★ 投诉参数映射（category 是枚举，不是原文抽取，按此表映射）：
  "被扣了两笔/多扣了/扣款/扣钱/乱扣费" → category="扣款争议"；
  质量问题/坏了/破损/是假货/与描述不符 → "商品质量"；
  物流慢/快递/没送到/包装破损 → "物流"；客服态度/服务差 → "服务态度"；其余 → "其他"。
  ★ 映射按"用户投诉的核心对象"判断，不是按出现某个词——"订单有问题"不特指质量时归"其他"。
  ★ category 禁止留空：没有命中明确分类就填"其他"，不要为分类追问用户。
  detail 取用户话中属于投诉的那部分原话（多诉求时不包含其他诉求的内容）。
  用户没提订单号时 orderId 留空——投诉可以不关联订单，不要为它追问。
- 不是写请求（咨询政策、闲聊、查状态等）→ plans 为空数组。
- 用户要求发放/领取关怀券 → issue_care_coupon{}（无需参数，金额由系统规则确定）；summary 写"发放 10 元关怀券"。
- 只输出结构化结果，不生成回复。`
        ),
        ...dialogue(history),
      ])) as { plans: Array<{ toolName: string | null; args: Record<string, unknown>; summary: string }> };

      // ★ 幻觉工具名 / null 工具名在这里过滤——空数组 = 非写请求，永不返回 null
      return (result.plans ?? []).filter(
        (p) => p.toolName !== null && WRITE_TOOL_NAMES.has(p.toolName)
      ) as WritePlan[];
    },
  };
}
