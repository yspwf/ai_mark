// import { ChatOpenAI } from "@langchain/openai";
// // import { OpenAI } from 'openai/client.js';
// import { StateGraph, Annotation } from "@langchain/langgraph";
// import { z } from "zod";

// // ========== 配置 ==========
// const GLM_API_KEY = 'sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw';
// const BASE_URL = 'https://api.siliconflow.cn/v1';

// // 意图清单
// const INTENT_LIST = [
//   "查询发货时间",
//   "催促发货",
//   "物流查询",
//   "物流异常反馈",
//   "申请退款",
//   "商品质量问题",
//   "发错货",
//   "申请换货",
//   "修改收货地址",
//   "优惠券问题",
//   "议价/优惠咨询",
//   "质保咨询",
//   "产品使用咨询",
//   "活动咨询",
//   "查询订单",
//   "退款到账时间咨询",
//   "运费咨询",
//   "发票咨询",
//   "取消订单",
//   "未知"
// ];

// // 阈值按业务调
// const THRESHOLD = {
//   high: 0.75,
//   low: 0.45,
// };

// // 状态定义
// const AgentState = Annotation.Root({
//   query: Annotation<string>(),
//   intent: Annotation<string | null>({ reducer: (_, v) => v }),
//   confidence: Annotation<number>({ reducer: (_, v) => v }),
//   confirmed: Annotation<boolean>({ reducer: (_, v) => v }),
//   reply: Annotation<string | null>({ reducer: (_, v) => v }),
//   route: Annotation<"tool" | "ask_confirm" | "reject" | null>({ reducer: (_, v) => v }),
// });

// // GLM 客户端（兼容 OpenAI）
// const glmClient = new ChatOpenAI({
//   apiKey: GLM_API_KEY,
//   configuration: {
//     baseURL: BASE_URL,
//   },
//   model: 'zai-org/GLM-5.3-Flash',
//   temperature: 0,
// //   logprobs: true,
// //   topLogprobs: 5,
// });

// // const glmClient = new OpenAI({
// //     apiKey: 'sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw',
// //     baseURL: 'https://api.siliconflow.cn/v1',
// //     timeout: 120000,
// //     dangerouslyAllowBrowser: false,
// // });

// // 结构化输出 schema
// const intentSchema = z.object({
//   intent: z.enum([INTENT_LIST[0], ...INTENT_LIST]),
//   confidence: z.number().min(0).max(1),
// });

// type IntentResult = z.infer<typeof intentSchema>;

// /** 意图识别节点：调用 GLM，输出意图 + 置信度 */
// async function classifyIntent(state: typeof AgentState.State) {
//   const prompt = `
// 你是电商客服意图分类器。
// 只能从下面列表选择一条意图输出，不要编造。
// 可选意图：${INTENT_LIST.join("、")}

// 用户问题：${state.query}
// 输出 JSON，格式：{"intent":"xxx","confidence":0~1}
// `;

//   const res = await glmClient.invoke([
//     { role: "user", content: prompt },
//   ]);

//   const raw = res.content.toString();
//   let parsed: IntentResult;
//   try {
//     parsed = intentSchema.parse(JSON.parse(raw));
//   } catch {
//     return {
//       intent: null,
//       confidence: 0,
//       route: "reject" as const,
//       reply: "我暂时无法理解您的问题，请联系人工客服。",
//     };
//   }

//   return {
//     intent: parsed.intent,
//     confidence: parsed.confidence,
//   };
// }

// /** 分支判断节点 */
// function decideRoute(state: typeof AgentState.State) {
//   const { confidence, confirmed } = state;

//   // 如果已经追问确认过，直接放行
//   if (confirmed) return "route_tool";

//   if (confidence >= THRESHOLD.high) {
//     return "route_tool";
//   } else if (confidence >= THRESHOLD.low) {
//     return "route_ask";
//   } else {
//     return "route_reject";
//   }
// }

// /** 高置信度：路由业务工具 */
// async function routeTool(state: typeof AgentState.State) {
//   const map: Record<string, string> = {
//     "申请退款": "【工具】发起退款流程",
//     "催促发货": "【工具】推送催单通知给仓库",
//     "物流查询": "【工具】调用物流接口",
//     "修改收货地址": "【工具】更新订单地址",
//   };
//   const action = map[state.intent!] ?? `【工具】通用处理：${state.intent}`;
//   return { reply: action, route: "tool" as const };
// }

// /** 中间置信度：追问确认 */
// async function askConfirm(state: typeof AgentState.State) {
//   return {
//     reply: `我猜您是想【${state.intent}】，对吗？`,
//     route: "ask_confirm" as const,
//   };
// }

// /** 低置信度：拒绝 / 转人工 */
// async function reject(state: typeof AgentState.State) {
//   return {
//     reply: "我暂时无法理解您的问题，请换个方式描述或者联系人工客服。",
//     route: "reject" as const,
//   };
// }

// // 图构建
// const graphBuilder = new StateGraph(AgentState)
//   .addNode("classifyIntent", classifyIntent)
//   .addNode("routeTool", routeTool)
//   .addNode("askConfirm", askConfirm)
//   .addNode("reject", reject)

//   .addEdge("__start__", "classifyIntent")
//   .addConditionalEdges("classifyIntent", decideRoute, {
//     route_tool: "routeTool",
//     route_ask: "askConfirm",
//     route_reject: "reject",
//   })

//   .addEdge("routeTool", "__end__")
//   .addEdge("askConfirm", "__end__")
//   .addEdge("reject", "__end__");

// const agentGraph = graphBuilder.compile();

// // ========== 调用示例 ==========
// async function runAgent(query: string, confirmed = false) {
//   const result = await agentGraph.invoke({
//     query,
//     intent: null,
//     confidence: 0,
//     confirmed,
//     reply: null,
//     route: null,
//   });
//   console.log(result);
//   return result;
// }

// // 测试
// // runAgent("我想退款");
// runAgent("帮我看下这个订单");



import { ChatOpenAI } from "@langchain/openai";
import { StateGraph, Annotation } from "@langchain/langgraph";
import { z } from "zod";

// ========== 配置 ==========
const GLM_API_KEY = 'sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw';
const BASE_URL = 'https://api.siliconflow.cn/v1';

const INTENT_LIST = [
  "查询发货时间",
  "催促发货",
  "物流查询",
  "物流异常反馈",
  "申请退款",
  "商品质量问题",
  "发错货",
  "申请换货",
  "修改收货地址",
  "优惠券问题",
  "议价/优惠咨询",
  "质保咨询",
  "产品使用咨询",
  "活动咨询",
  "查询订单",
  "退款到账时间咨询",
  "运费咨询",
  "发票咨询",
  "取消订单",
  "查看商品",
];

const THRESHOLD = {
  high: 0.75,
  low: 0.45,
};

// 意图 -> 必填槽配置
const INTENT_SLOT_REQUIRE: Record<string, Array<{ key: string; label: string }>> = {
  "申请退款": [
    { key: "orderId", label: "订单号" },
    { key: "productName", label: "商品名称" },
  ],
  "催促发货": [{ key: "orderId", label: "订单号" }],
  "查看商品": [{ key: "productName", label: "商品名称" }],
  "修改收货地址": [{ key: "orderId", label: "订单号" }],
  "物流查询": [{ key: "orderId", label: "订单号" }],
};

// 状态：slot 为通用 kv，增加当前正在收集的槽位字段
const AgentState = Annotation.Root({
  query: Annotation<string>(),
  intent: Annotation<string | null>({ reducer: (_, v) => v }),
  confidence: Annotation<number>({ reducer: (_, v) => v }),
  confirmed: Annotation<boolean>({ reducer: (_, v) => v }),
  reply: Annotation<string | null>({ reducer: (_, v) => v }),
  route: Annotation<"tool" | "ask_confirm" | "ask_slot" | "reject" | null>({ reducer: (_, v) => v }),
  slot: Annotation<Record<string, string>>({ reducer: (prev, next) => ({ ...prev, ...next }) }),
  pendingSlotKey: Annotation<string | null>({ reducer: (_, v) => v }),
  pendingSlotLabel: Annotation<string | null>({ reducer: (_, v) => v }),
});

const glmClient = new ChatOpenAI({
  apiKey: GLM_API_KEY,
  configuration: {
    baseURL: BASE_URL,
  },
  model: 'zai-org/GLM-5.3-Flash',
  temperature: 0,
});

const intentSchema = z.object({
  intent: z.enum([INTENT_LIST[0], ...INTENT_LIST]),
  confidence: z.number().min(0).max(1),
  slot: z.record(z.string(), z.string()).default({}),
});
type IntentResult = z.infer<typeof intentSchema>;

/** 意图识别 */
async function classifyIntent(state: typeof AgentState.State) {
  // 如果正在收集槽，不再重新分类意图
  if (state.pendingSlotKey) return {};

  const prompt = `
你是电商客服意图分类器。
只能从下面列表选择一条意图输出，不要编造。
可选意图：${INTENT_LIST.join("、")}

用户问题：${state.query}
根据识别出的意图，提取用户已明确提供的必填信息：订单号写入 orderId，商品名称写入 productName。
未明确提供的字段不要猜测，也不要输出。
输出 JSON，格式：{"intent":"xxx","confidence":0~1,"slot":{"字段名":"字段值"}}
`;

  const res = await glmClient.invoke([{ role: "user", content: prompt }]);
  const raw = res.content.toString();
  let parsed: IntentResult;
  try {
    parsed = intentSchema.parse(JSON.parse(raw));
  } catch {
    return {
      intent: null,
      confidence: 0,
      route: "reject" as const,
      reply: "我暂时无法理解您的问题，请联系人工客服。",
    };
  }
  return {
    intent: parsed.intent,
    confidence: parsed.confidence,
    slot: parsed.slot,
  };
}

/** 槽校验节点：将第一个缺失的必填槽写入状态。 */
function checkSlot(state: typeof AgentState.State) {
  const { intent, slot } = state;
  if (!intent) {
    return { pendingSlotKey: null, pendingSlotLabel: null };
  }

  const required = INTENT_SLOT_REQUIRE[intent] ?? [];
  const missing = required.find((item) => !slot[item.key]);

  return {
    pendingSlotKey: missing?.key ?? null,
    pendingSlotLabel: missing?.label ?? null,
  };
}

/** 仅供条件边选择下一节点；不作为图节点注册。 */
function decideAfterSlotCheck(state: typeof AgentState.State) {
  if (!state.intent) return "route_reject" as const;
  if (state.pendingSlotKey) return "route_ask_slot" as const;

  // 槽全部齐全，走原有置信度 + 确认分支
  if (state.confirmed || state.confidence >= THRESHOLD.high) {
    return "route_tool" as const;
  }
  if (state.confidence >= THRESHOLD.low) return "route_ask" as const;
  return "route_reject";
}

/** 追问当前缺失槽 */
async function askSlot(state: typeof AgentState.State) {
  return {
    reply: `请提供一下【${state.pendingSlotLabel}】`,
    route: "ask_slot" as const,
    pendingSlotKey: state.pendingSlotKey,
  };
}

async function routeTool(state: typeof AgentState.State) {
  const map: Record<string, string> = {
    "申请退款": `【工具】发起退款流程，订单号：${state.slot.orderId}，商品：${state.slot.productName}`,
    "催促发货": `【工具】推送催单通知，订单号：${state.slot.orderId}`,
    "查看商品": `【工具】查询商品详情：${state.slot.productName}`,
    "修改收货地址": `【工具】更新订单地址，订单号：${state.slot.orderId}`,
    "物流查询": `【工具】查询物流，订单号：${state.slot.orderId}`,
  };
  const action = map[state.intent!] ?? `【工具】通用处理：${state.intent}`;
  return {
    reply: action,
    route: "tool" as const,
    pendingSlotKey: null,
    pendingSlotLabel: null,
  };
}

async function askConfirm(state: typeof AgentState.State) {
  return {
    reply: `我猜您是想【${state.intent}】，对吗？`,
    route: "ask_confirm" as const,
    pendingSlotKey: null,
    pendingSlotLabel: null,
  };
}

async function reject() {
  return {
    reply: "我暂时无法理解您的问题，请换个方式描述或者联系人工客服。",
    route: "reject" as const,
    pendingSlotKey: null,
    pendingSlotLabel: null,
  };
}

// 构图
const graphBuilder = new StateGraph(AgentState)
  .addNode("classifyIntent", classifyIntent)
  .addNode("checkSlot", checkSlot)
  .addNode("routeTool", routeTool)
  .addNode("askConfirm", askConfirm)
  .addNode("askSlot", askSlot)
  .addNode("reject", reject)

  .addEdge("__start__", "classifyIntent")
  .addEdge("classifyIntent", "checkSlot")
  .addConditionalEdges("checkSlot", decideAfterSlotCheck, {
    route_tool: "routeTool",
    route_ask: "askConfirm",
    route_ask_slot: "askSlot",
    route_reject: "reject",
  })

  .addEdge("routeTool", "__end__")
  .addEdge("askConfirm", "__end__")
  .addEdge("askSlot", "__end__")
  .addEdge("reject", "__end__");

const agentGraph = graphBuilder.compile();

type RunExtra = {
  confirmed?: boolean;
  slot?: Record<string, string>;
};

async function runAgent(query: string, extra: RunExtra = {}) {
  const result = await agentGraph.invoke({
    query,
    intent: null,
    confidence: 0,
    confirmed: !!extra.confirmed,
    reply: null,
    route: null,
    slot: extra.slot ?? {},
    pendingSlotKey: null,
    pendingSlotLabel: null,
  });
  console.log(result);
  return result;
}

// 测试流程示例
// 1. 用户：我想看一下商品 → 意图=查看商品，缺少 productName
// runAgent("我想看一下商品");

// runAgent("我想看一下商品无线耳机");

// 2. 用户回复：无线耳机 → 填充 slot.productName，校验通过进入工具
// runAgent("无线耳机", { slot: { productName: "无线耳机" } });

// 3. 用户：我要退款 → 先问订单号，拿到后再问商品名称
// runAgent("我要退款");

runAgent("我购买的东西到哪里了？");
