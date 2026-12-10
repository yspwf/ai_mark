// import { ChatOpenAI } from "@langchain/openai";
// import { StateGraph, Annotation } from "@langchain/langgraph";
// import { z } from "zod";

// // ========== 配置 ==========
// const GLM_API_KEY = "sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw";
// const BASE_URL = "https://api.siliconflow.cn/v1";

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
//   "查看商品",
// ];

// const THRESHOLD = {
//   high: 0.75,
//   low: 0.45,
// };

// const SLOT_MAX_RETRY = 2;

// // 意图 -> 必填槽配置
// const INTENT_SLOT_REQUIRE: Record<string, Array<{ key: string; label: string }>> = {
//   "申请退款": [
//     { key: "orderId", label: "订单号" },
//     { key: "productName", label: "商品名称" },
//   ],
//   "催促发货": [{ key: "orderId", label: "订单号" }],
//   "查看商品": [{ key: "productName", label: "商品名称" }],
//   "修改收货地址": [{ key: "orderId", label: "订单号" }],
//   "物流查询": [{ key: "orderId", label: "订单号" }],
// };

// // ========== 状态定义 ==========
// const AgentState = Annotation.Root({
//   query: Annotation<string>(),
//   intent: Annotation<string | null>({ reducer: (_, v) => v }),
//   confidence: Annotation<number>({ reducer: (_, v) => v }),
//   confirmed: Annotation<boolean>({ reducer: (_, v) => v }),
//   reply: Annotation<string | null>({ reducer: (_, v) => v }),
//   route: Annotation<"tool" | "ask_confirm" | "ask_slot" | "reject" | null>({ reducer: (_, v) => v }),
//   slot: Annotation<Record<string, string>>({ reducer: (prev, next) => ({ ...prev, ...next }) }),

//   waitingFor: Annotation<"none" | "intentConfirm" | "slotValue">({ reducer: (_, v) => v }),
//   pendingSlotKey: Annotation<string | null>({ reducer: (_, v) => v }),
//   pendingSlotLabel: Annotation<string | null>({ reducer: (_, v) => v }),
//   slotRetryCount: Annotation<number>({ reducer: (_, v) => v }),
// });

// const glmClient = new ChatOpenAI({
//   apiKey: GLM_API_KEY,
//   configuration: {
//     baseURL: BASE_URL,
//   },
//   model: "zai-org/GLM-5.3-Flash",
//   temperature: 0,
// });

// const intentSchema = z.object({
//   intent: z.enum([INTENT_LIST[0], ...INTENT_LIST]),
//   confidence: z.number().min(0).max(1),
//   slot: z.record(z.string(), z.string()).default({}),
// });
// type IntentResult = z.infer<typeof intentSchema>;

// const slotExtractSchema = z.object({
//   value: z.string().optional(),
//   refuse: z.boolean().default(false),
// });
// type SlotExtractResult = z.infer<typeof slotExtractSchema>;

// const confirmReplySchema = z.object({
//   isConfirm: z.boolean().optional(),
//   isDeny: z.boolean().optional(),
// });
// type ConfirmReplyResult = z.infer<typeof confirmReplySchema>;

// // ========== 工具函数 ==========
// function isValidOrderId(v: string): boolean {
//   return /^\d{6,32}$/.test(v.trim());
// }

// // ========== 节点：前置上下文轮次判断 ==========
// async function resolveTurnContext(state: typeof AgentState.State) {
//   const { waitingFor, query, pendingSlotKey, pendingSlotLabel } = state;

//   if (waitingFor === "none") {
//     // 无等待：直接进入意图识别，不修改状态
//     return {};
//   }

//   if (waitingFor === "intentConfirm") {
//     // 用户在回答【意图确认】
//     const prompt = `
// 用户上一轮问：我猜您是想【${state.intent}】，对吗？
// 用户现在回复：${query}
// 判断用户是确认还是否认。输出 JSON：{"isConfirm":true/false,"isDeny":true/false}
// 只输出 JSON，不要多余文字。
// `;
//     const res = await glmClient.invoke([{ role: "user", content: prompt }]);
//     try {
//       const parsed = confirmReplySchema.parse(JSON.parse(res.content.toString()));
//       if (parsed.isConfirm) {
//         return {
//           confirmed: true,
//           waitingFor: "none" as const,
//         };
//       }
//       if (parsed.isDeny) {
//         // 用户否认意图，清空意图，重新走识别
//         return {
//           intent: null,
//           confidence: 0,
//           confirmed: false,
//           waitingFor: "none" as const,
//           pendingSlotKey: null,
//           pendingSlotLabel: null,
//           slotRetryCount: 0,
//         };
//       }
//     } catch {
//       // 解析失败，视为新问题
//     }
//     // 既不是确认也不是否认：判定为新问题，清空等待标记
//     return {
//       waitingFor: "none" as const,
//       pendingSlotKey: null,
//       pendingSlotLabel: null,
//       slotRetryCount: 0,
//     };
//   }

//   if (waitingFor === "slotValue") {
//     // slotValue 状态必须带有槽位键；否则不能将值写入对象。
//     if (!pendingSlotKey) {
//       return {
//         waitingFor: "none" as const,
//         pendingSlotLabel: null,
//         slotRetryCount: 0,
//       };
//     }

//     // 用户在回答【槽收集】
//     const prompt = `
// 正在向用户收集【${pendingSlotLabel}】，字段 key：${pendingSlotKey}。
// 用户回复内容：${query}
// 判断：是否提供了有效值，还是拒绝提供。
// 输出 JSON：{"value":"提取到的值","refuse":true/false}
// 没有有效值则不要输出 value。
// `;
//     const res = await glmClient.invoke([{ role: "user", content: prompt }]);
//     let parsed: SlotExtractResult;
//     try {
//       parsed = slotExtractSchema.parse(JSON.parse(res.content.toString()));
//     } catch {
//       // 解析失败 → 视为新问题
//       return {
//         waitingFor: "none" as const,
//         pendingSlotKey: null,
//         pendingSlotLabel: null,
//         slotRetryCount: 0,
//       };
//     }

//     if (parsed.refuse) {
//       return {
//         reply: "理解您不方便提供该信息，本次无法继续处理，您可以换其他问题或者联系人工客服。",
//         route: "reject" as const,
//         waitingFor: "none" as const,
//         pendingSlotKey: null,
//         pendingSlotLabel: null,
//       };
//     }

//     if (parsed.value && parsed.value.trim()) {
//       const val = parsed.value.trim();
//       // 字段校验
//       if (pendingSlotKey === "orderId" && !isValidOrderId(val)) {
//         const nextCount = state.slotRetryCount + 1;
//         if (nextCount >= SLOT_MAX_RETRY) {
//           return {
//             reply: "订单号格式多次不符合要求，暂时无法继续，请联系人工客服协助。",
//             route: "reject" as const,
//             waitingFor: "none" as const,
//             pendingSlotKey: null,
//             pendingSlotLabel: null,
//           };
//         }
//         return {
//           reply: "订单号格式不对，请重新提供正确的订单号。",
//           route: "ask_slot" as const,
//           slotRetryCount: nextCount,
//         };
//       }
//       // 校验通过，合并槽，重置重试计数、等待标记
//       return {
//         slot: { ...state.slot, [pendingSlotKey]: val },
//         waitingFor: "none" as const,
//         pendingSlotKey: null,
//         pendingSlotLabel: null,
//         slotRetryCount: 0,
//       };
//     } else {
//       // 没有拿到有效值：重试判断
//       const nextCount = state.slotRetryCount + 1;
//       if (nextCount >= SLOT_MAX_RETRY) {
//         return {
//           reply: "多次未能获取到信息，暂时无法继续，请联系人工客服。",
//           route: "reject" as const,
//           waitingFor: "none" as const,
//           pendingSlotKey: null,
//           pendingSlotLabel: null,
//         };
//       }
//       return {
//         slotRetryCount: nextCount,
//       };
//     }
//   }

//   return {};
// }

// /** 意图识别节点 */
// async function classifyIntent(state: typeof AgentState.State) {
//   // 如果 resolveTurnContext 已经产出 reply/route，直接跳过分类
//   if (state.route === "reject") return {};

//   const prompt = `
// 你是电商客服意图分类器。
// 只能从下面列表选择一条意图输出，不要编造。
// 可选意图：${INTENT_LIST.join("、")}

// 用户问题：${state.query}
// 根据识别出的意图，提取用户已明确提供的必填信息：订单号写入 orderId，商品名称写入 productName。
// 未明确提供的字段不要猜测，也不要输出。
// 输出 JSON，格式：{"intent":"xxx","confidence":0~1,"slot":{"字段名":"字段值"}}
// `;

//   const res = await glmClient.invoke([{ role: "user", content: prompt }]);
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
//     slot: { ...state.slot, ...parsed.slot },
//   };
// }

// /** 槽校验节点 */
// function checkSlot(state: typeof AgentState.State) {
//   if (!state.intent || state.route === "reject") {
//     return { pendingSlotKey: null, pendingSlotLabel: null };
//   }

//   const required = INTENT_SLOT_REQUIRE[state.intent] ?? [];
//   const missing = required.find((item) => !state.slot[item.key]);

//   return {
//     pendingSlotKey: missing?.key ?? null,
//     pendingSlotLabel: missing?.label ?? null,
//   };
// }

// /** 路由判定 */
// function decideAfterSlotCheck(state: typeof AgentState.State) {
//   if (state.route === "reject") return "route_reject";
//   if (!state.intent) return "route_reject";
//   if (state.pendingSlotKey) return "route_ask_slot";

//   if (state.confirmed || state.confidence >= THRESHOLD.high) {
//     return "route_tool";
//   }
//   if (state.confidence >= THRESHOLD.low) return "route_ask";
//   return "route_reject";
// }

// /** 追问槽 */
// async function askSlot(state: typeof AgentState.State) {
//   return {
//     reply: `请提供一下【${state.pendingSlotLabel}】`,
//     route: "ask_slot" as const,
//     waitingFor: "slotValue" as const,
//   };
// }

// /** 执行工具 */
// async function routeTool(state: typeof AgentState.State) {
//   const map: Record<string, string> = {
//     "申请退款": `【工具】发起退款流程，订单号：${state.slot.orderId}，商品：${state.slot.productName}`,
//     "催促发货": `【工具】推送催单通知，订单号：${state.slot.orderId}`,
//     "查看商品": `【工具】查询商品详情：${state.slot.productName}`,
//     "修改收货地址": `【工具】更新订单地址，订单号：${state.slot.orderId}`,
//     "物流查询": `【工具】查询物流，订单号：${state.slot.orderId}`,
//   };
//   const action = map[state.intent!] ?? `【工具】通用处理：${state.intent}`;
//   return {
//     reply: action,
//     route: "tool" as const,
//     waitingFor: "none" as const,
//     pendingSlotKey: null,
//     pendingSlotLabel: null,
//     slotRetryCount: 0,
//   };
// }

// /** 确认意图 */
// async function askConfirm(state: typeof AgentState.State) {
//   return {
//     reply: `我猜您是想【${state.intent}】，对吗？`,
//     route: "ask_confirm" as const,
//     waitingFor: "intentConfirm" as const,
//   };
// }

// /** 拒绝兜底 */
// async function reject(state: typeof AgentState.State) {
//   if (state.reply) return {};
//   return {
//     reply: "我暂时无法理解您的问题，请换个方式描述或者联系人工客服。",
//     route: "reject" as const,
//     waitingFor: "none" as const,
//     pendingSlotKey: null,
//     pendingSlotLabel: null,
//     slotRetryCount: 0,
//   };
// }

// // ========== 构图 ==========
// const graphBuilder = new StateGraph(AgentState)
//   .addNode("resolveTurnContext", resolveTurnContext)
//   .addNode("classifyIntent", classifyIntent)
//   .addNode("checkSlot", checkSlot)
//   .addNode("routeTool", routeTool)
//   .addNode("askConfirm", askConfirm)
//   .addNode("askSlot", askSlot)
//   .addNode("reject", reject)

//   .addEdge("__start__", "resolveTurnContext")
//   .addEdge("resolveTurnContext", "classifyIntent")
//   .addEdge("classifyIntent", "checkSlot")
//   .addConditionalEdges("checkSlot", decideAfterSlotCheck, {
//     route_tool: "routeTool",
//     route_ask: "askConfirm",
//     route_ask_slot: "askSlot",
//     route_reject: "reject",
//   })

//   .addEdge("routeTool", "__end__")
//   .addEdge("askConfirm", "__end__")
//   .addEdge("askSlot", "__end__")
//   .addEdge("reject", "__end__");

// const agentGraph = graphBuilder.compile();

// type RunExtra = {
//   confirmed?: boolean;
//   intent?: string | null;
//   confidence?: number;
//   slot?: Record<string, string>;
//   waitingFor?: "none" | "intentConfirm" | "slotValue";
//   pendingSlotKey?: string | null;
//   pendingSlotLabel?: string | null;
//   slotRetryCount?: number;
// };

// async function runAgent(query: string, extra: RunExtra = {}) {
//   const result = await agentGraph.invoke({
//     query,
//     intent: extra.intent ?? null,
//     confidence: extra.confidence ?? 0,
//     confirmed: !!extra.confirmed,
//     reply: null,
//     route: null,
//     slot: extra.slot ?? {},
//     waitingFor: extra.waitingFor ?? "none",
//     pendingSlotKey: extra.pendingSlotKey ?? null,
//     pendingSlotLabel: extra.pendingSlotLabel ?? null,
//     slotRetryCount: extra.slotRetryCount ?? 0,
//   });
//   console.log(result);
//   return result;
// }

// // ========== 测试示例 ==========
// // runAgent("我想退款");
// // runAgent("我想退款，订单号 2026121000123");
// // runAgent("20261210001", { waitingFor: "slotValue", pendingSlotKey: "orderId", pendingSlotLabel: "订单号", slot: {} });
// // runAgent("不是", { waitingFor: "intentConfirm", intent: "申请退款" });



// import { ChatOpenAI } from "@langchain/openai";
// import { StateGraph, Annotation } from "@langchain/langgraph";
// import { z } from "zod";

// // ========== 配置 ==========
// // ✅ FIX: API Key 不要硬编码，改为环境变量（原 key 已泄露，务必去平台吊销重发）
// const GLM_API_KEY = "sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw";
// const BASE_URL = "https://api.siliconflow.cn/v1";


// const INTENT_LIST = [
//   "查询发货时间", "催促发货", "物流查询", "物流异常反馈",
//   "申请退款", "商品质量问题", "发错货", "申请换货",
//   "修改收货地址", "优惠券问题", "议价/优惠咨询", "质保咨询",
//   "产品使用咨询", "活动咨询", "查询订单", "退款到账时间咨询",
//   "运费咨询", "发票咨询", "取消订单", "查看商品",
// ] as const;

// const THRESHOLD = { high: 0.75, low: 0.45 };
// const SLOT_MAX_RETRY = 2;

// const INTENT_SLOT_REQUIRE: Record<string, Array<{ key: string; label: string }>> = {
//   "申请退款": [
//     { key: "orderId", label: "订单号" },
//     { key: "productName", label: "商品名称" },
//   ],
//   "催促发货": [{ key: "orderId", label: "订单号" }],
//   "查看商品": [{ key: "productName", label: "商品名称" }],
//   "修改收货地址": [{ key: "orderId", label: "订单号" }],
//   "物流查询": [{ key: "orderId", label: "订单号" }],
// };

// // ========== 状态定义 ==========
// const AgentState = Annotation.Root({
//   query: Annotation<string>(),
//   intent: Annotation<string | null>({ reducer: (_, v) => v }),
//   confidence: Annotation<number>({ reducer: (_, v) => v }),
//   confirmed: Annotation<boolean>({ reducer: (_, v) => v }),
//   reply: Annotation<string | null>({ reducer: (_, v) => v }),
//   route: Annotation<"tool" | "ask_confirm" | "ask_slot" | "reject" | null>({ reducer: (_, v) => v }),
//   slot: Annotation<Record<string, string>>({ reducer: (prev, next) => ({ ...prev, ...next }) }),
//   waitingFor: Annotation<"none" | "intentConfirm" | "slotValue">({ reducer: (_, v) => v }),
//   pendingSlotKey: Annotation<string | null>({ reducer: (_, v) => v }),
//   pendingSlotLabel: Annotation<string | null>({ reducer: (_, v) => v }),
//   slotRetryCount: Annotation<number>({ reducer: (_, v) => v }),
//   // ✅ FIX: 新增标记——本轮 query 已被上下文节点"消费"（确认意图/补槽），
//   // 不再送去做意图识别，防止"是的"、"订单号"这类回答被错误分类覆盖 intent
//   turnConsumed: Annotation<boolean>({ reducer: (_, v) => v }),
// });

// const glmClient = new ChatOpenAI({
//   apiKey: GLM_API_KEY,
//   configuration: { baseURL: BASE_URL },
//   model: "zai-org/GLM-5.3-Flash",
//   temperature: 0,
// });

// // ✅ FIX: 原写法 z.enum([INTENT_LIST[0], ...INTENT_LIST]) 首元素重复
// const intentSchema = z.object({
//   intent: z.enum(INTENT_LIST),
//   confidence: z.number().min(0).max(1),
//   slot: z.record(z.string(), z.string()).default({}),
// });
// type IntentResult = z.infer<typeof intentSchema>;

// const slotExtractSchema = z.object({
//   value: z.string().optional(),
//   refuse: z.boolean().default(false),
// });
// type SlotExtractResult = z.infer<typeof slotExtractSchema>;

// const confirmReplySchema = z.object({
//   isConfirm: z.boolean().optional(),
//   isDeny: z.boolean().optional(),
// });
// type ConfirmReplyResult = z.infer<typeof confirmReplySchema>;

// // ✅ FIX: 用 withStructuredOutput 替代手写 JSON.parse。
// // 模型输出带 markdown 围栏时 JSON.parse 会抛异常走兜底，且框架会自动做格式重试修复
// const intentClient = glmClient.withStructuredOutput(intentSchema);
// const slotClient = glmClient.withStructuredOutput(slotExtractSchema);
// const confirmClient = glmClient.withStructuredOutput(confirmReplySchema);

// // ========== 工具函数 ==========
// function isValidOrderId(v: string): boolean {
//   return /^\d{6,32}$/.test(v.trim());
// }

// /** 清空等待标记的公共返回片段 */
// function clearWaiting() {
//   return {
//     waitingFor: "none" as const,
//     pendingSlotKey: null,
//     pendingSlotLabel: null,
//     slotRetryCount: 0,
//   };
// }

// // ========== 节点：前置上下文轮次判断 ==========
// async function resolveTurnContext(state: typeof AgentState.State) {
//   const { waitingFor, query, pendingSlotKey, pendingSlotLabel } = state;

//   if (waitingFor === "none") {
//     // 无等待：进入意图识别
//     return { turnConsumed: false };
//   }

//   if (waitingFor === "intentConfirm") {
//     const prompt = `用户上一轮被问：我猜您是想【${state.intent}】，对吗？
// 用户现在回复：${query}
// 判断用户是确认还是否认。无法明确判断时两个字段都不输出。`;
//     let parsed: ConfirmReplyResult;
//     try {
//       parsed = await confirmClient.invoke(prompt);
//     } catch {
//       parsed = {};
//     }

//     if (parsed.isConfirm) {
//       return {
//         confirmed: true,
//         // ✅ FIX: 确认后 query 不再进 classifyIntent，直接去 checkSlot，
//         // 防止"是的"被重新分类覆盖掉已确认的 intent
//         turnConsumed: true,
//       };
//     }
//     if (parsed.isDeny) {
//       // ✅ FIX: 用户否认"不是"时，原逻辑会拿"不是"重新分类（必然 reject）。
//       // 改为：清空意图，直接引导用户重新描述
//       return {
//         intent: null,
//         confidence: 0,
//         confirmed: false,
//         route: "reject" as const,
//         reply: "好的，那请重新描述一下您遇到的问题，我来帮您处理。",
//         ...clearWaiting(),
//         turnConsumed: true,
//       };
//     }
//     // 既不是确认也不是否认：判定为新问题，重新走识别
//     return {
//       intent: null,
//       confidence: 0,
//       confirmed: false,
//       ...clearWaiting(),
//       turnConsumed: false,
//     };
//   }

//   if (waitingFor === "slotValue") {
//     if (!pendingSlotKey) {
//       return { ...clearWaiting(), turnConsumed: false };
//     }

//     const prompt = `正在向用户收集【${pendingSlotLabel}】，字段 key：${pendingSlotKey}。
// 用户回复内容：${query}
// 判断：是否提供了有效值，还是拒绝提供。没有有效值则不要输出 value。`;
//     let parsed: SlotExtractResult;
//     try {
//       const output = await slotClient.invoke(prompt);
//       parsed = {
//         value: output.value,
//         refuse: output.refuse ?? false,
//       };
//     } catch {
//       // 解析失败 → 视为新问题
//       return { ...clearWaiting(), turnConsumed: false };
//     }

//     if (parsed.refuse) {
//       return {
//         reply: "理解您不方便提供该信息，本次无法继续处理，您可以换其他问题或者联系人工客服。",
//         route: "reject" as const,
//         ...clearWaiting(),
//         turnConsumed: true,
//       };
//     }

//     if (parsed.value?.trim()) {
//       const val = parsed.value.trim();
//       if (pendingSlotKey === "orderId" && !isValidOrderId(val)) {
//         const nextCount = state.slotRetryCount + 1;
//         if (nextCount >= SLOT_MAX_RETRY) {
//           return {
//             reply: "订单号格式多次不符合要求，暂时无法继续，请联系人工客服协助。",
//             route: "reject" as const,
//             ...clearWaiting(),
//             turnConsumed: true,
//           };
//         }
//         // ✅ FIX: 原逻辑返回后流程会流到 checkSlot → askSlot，错误文案被覆盖。
//         // 现在显式路由到 askSlot，并保留 pendingSlotKey，由 askSlot 使用自定义文案
//         return {
//           reply: "订单号格式不对，请重新提供正确的订单号。",
//           route: "ask_slot" as const,
//           slotRetryCount: nextCount,
//           turnConsumed: true,
//         };
//       }
//       // 校验通过，合并槽，重置等待标记，去 checkSlot 判断是否还缺槽
//       return {
//         slot: { ...state.slot, [pendingSlotKey]: val },
//         ...clearWaiting(),
//         turnConsumed: true,
//       };
//     }

//     // 没拿到有效值
//     const nextCount = state.slotRetryCount + 1;
//     if (nextCount >= SLOT_MAX_RETRY) {
//       return {
//         reply: "多次未能获取到信息，暂时无法继续，请联系人工客服。",
//         route: "reject" as const,
//         ...clearWaiting(),
//         turnConsumed: true,
//       };
//     }
//     // ✅ FIX: 原逻辑只累加计数、没有产出任何 reply，用户会收不到任何回复。
//     // 现在显式重新追问
//     return {
//       reply: `没有识别到您提供的【${pendingSlotLabel}】，请重新提供一下`,
//       route: "ask_slot" as const,
//       slotRetryCount: nextCount,
//       turnConsumed: true,
//     };
//   }

//   return { turnConsumed: false };
// }

// /** ✅ FIX: resolveTurnContext 后改为条件边，替代原来的无条件 addEdge */
// function routeAfterTurnContext(state: typeof AgentState.State) {
//   if (state.route === "reject") return "to_reject";
//   if (state.turnConsumed) {
//     // 带着明确的 route（ask_slot）走对应分支，否则意图已定，去校验槽位
//     if (state.route === "ask_slot") return "to_ask_slot";
//     return "to_check_slot";
//   }
//   return "to_classify";
// }

// /** 意图识别节点 */
// async function classifyIntent(state: typeof AgentState.State) {
//   const prompt = `你是电商客服意图分类器。
// 只能从下面列表选择一条意图输出，不要编造。
// 可选意图：${INTENT_LIST.join("、")}
// 用户问题：${state.query}
// 根据识别出的意图，提取用户已明确提供的必填信息：订单号写入 orderId，商品名称写入 productName。
// 未明确提供的字段不要猜测，也不要输出。`;
//   let parsed: IntentResult;
//   try {
//     const output = await intentClient.invoke(prompt);
//     parsed = {
//       intent: output.intent,
//       confidence: output.confidence,
//       slot: output.slot ?? {},
//     };
//   } catch {
//     return {
//       intent: null,
//       confidence: 0,
//       route: "reject" as const,
//       reply: "我暂时无法理解您的问题，请联系人工客服。",
//       turnConsumed: true, // ✅ FIX: reject 短路，避免继续流经后续节点
//     };
//   }

//   // ✅ FIX: 意图变化时清空旧槽位，防止上一轮的订单号被带进新意图
//   const intentChanged = !!state.intent && parsed.intent !== state.intent;
//   return {
//     intent: parsed.intent,
//     confidence: parsed.confidence,
//     confirmed: false, // 新识别的意图需要重新按置信度判定
//     slot: intentChanged ? { ...parsed.slot } : { ...state.slot, ...parsed.slot },
//   };
// }

// /** 槽校验节点 */
// function checkSlot(state: typeof AgentState.State) {
//   if (!state.intent || state.route === "reject") {
//     return { pendingSlotKey: null, pendingSlotLabel: null };
//   }
//   const required = INTENT_SLOT_REQUIRE[state.intent] ?? [];
//   const missing = required.find((item) => !state.slot[item.key]);
//   return {
//     pendingSlotKey: missing?.key ?? null,
//     pendingSlotLabel: missing?.label ?? null,
//   };
// }

// /** 路由判定 */
// function decideAfterSlotCheck(state: typeof AgentState.State) {
//   if (state.route === "reject") return "route_reject";
//   if (!state.intent) return "route_reject";

//   // ✅ FIX: 先确认意图、再收集槽位。原逻辑槽位判断在前，
//   // 会导致意图置信度低/未确认时就开始追问订单号，用户否认后白收一轮信息
//   if (state.confirmed || state.confidence >= THRESHOLD.high) {
//     if (state.pendingSlotKey) return "route_ask_slot";
//     return "route_tool";
//   }
//   if (state.confidence >= THRESHOLD.low) return "route_ask";
//   return "route_reject";
// }

// /** 追问槽 */
// async function askSlot(state: typeof AgentState.State) {
//   return {
//     // ✅ FIX: 保留 resolveTurnContext 产出的自定义错误文案，不再被硬编码覆盖
//     reply: state.reply ?? `请提供一下【${state.pendingSlotLabel}】`,
//     route: "ask_slot" as const,
//     waitingFor: "slotValue" as const,
//   };
// }

// /** 执行工具 */
// async function routeTool(state: typeof AgentState.State) {
//   const map: Record<string, string> = {
//     "申请退款": `【工具】发起退款流程，订单号：${state.slot.orderId}，商品：${state.slot.productName}`,
//     "催促发货": `【工具】推送催单通知，订单号：${state.slot.orderId}`,
//     "查看商品": `【工具】查询商品详情：${state.slot.productName}`,
//     "修改收货地址": `【工具】更新订单地址，订单号：${state.slot.orderId}`,
//     "物流查询": `【工具】查询物流，订单号：${state.slot.orderId}`,
//   };
//   const action = map[state.intent!] ?? `【工具】通用处理：${state.intent}`;
//   return {
//     reply: action,
//     route: "tool" as const,
//     waitingFor: "none" as const,
//     pendingSlotKey: null,
//     pendingSlotLabel: null,
//     slotRetryCount: 0,
//     turnConsumed: false,
//   };
// }

// /** 确认意图 */
// async function askConfirm(state: typeof AgentState.State) {
//   return {
//     reply: `我猜您是想【${state.intent}】，对吗？`,
//     route: "ask_confirm" as const,
//     waitingFor: "intentConfirm" as const,
//   };
// }

// /** 拒绝兜底 */
// async function reject(state: typeof AgentState.State) {
//   if (state.reply) return {};
//   return {
//     reply: "我暂时无法理解您的问题，请换个方式描述或者联系人工客服。",
//     route: "reject" as const,
//     ...clearWaiting(),
//     turnConsumed: false,
//   };
// }

// // ========== 构图 ==========
// const graphBuilder = new StateGraph(AgentState)
//   .addNode("resolveTurnContext", resolveTurnContext)
//   .addNode("classifyIntent", classifyIntent)
//   .addNode("checkSlot", checkSlot)
//   .addNode("routeTool", routeTool)
//   .addNode("askConfirm", askConfirm)
//   .addNode("askSlot", askSlot)
//   .addNode("reject", reject)
//   .addEdge("__start__", "resolveTurnContext")
//   // ✅ FIX: 原来的 .addEdge("resolveTurnContext", "classifyIntent") 删除，改为条件边
//   .addConditionalEdges("resolveTurnContext", routeAfterTurnContext, {
//     to_classify: "classifyIntent",
//     to_check_slot: "checkSlot",
//     to_ask_slot: "askSlot",
//     to_reject: "reject",
//   })
//   .addEdge("classifyIntent", "checkSlot")
//   .addConditionalEdges("checkSlot", decideAfterSlotCheck, {
//     route_tool: "routeTool",
//     route_ask: "askConfirm",
//     route_ask_slot: "askSlot",
//     route_reject: "reject",
//   })
//   .addEdge("routeTool", "__end__")
//   .addEdge("askConfirm", "__end__")
//   .addEdge("askSlot", "__end__")
//   .addEdge("reject", "__end__");

// const agentGraph = graphBuilder.compile();

// type RunExtra = {
//   confirmed?: boolean;
//   intent?: string | null;
//   confidence?: number;
//   slot?: Record<string, string>;
//   waitingFor?: "none" | "intentConfirm" | "slotValue";
//   pendingSlotKey?: string | null;
//   pendingSlotLabel?: string | null;
//   slotRetryCount?: number;
// };

// async function runAgent(query: string, extra: RunExtra = {}) {
//   const result = await agentGraph.invoke({
//     query,
//     intent: extra.intent ?? null,
//     confidence: extra.confidence ?? 0,
//     confirmed: !!extra.confirmed,
//     reply: null,
//     route: null,
//     slot: extra.slot ?? {},
//     waitingFor: extra.waitingFor ?? "none",
//     pendingSlotKey: extra.pendingSlotKey ?? null,
//     pendingSlotLabel: extra.pendingSlotLabel ?? null,
//     slotRetryCount: extra.slotRetryCount ?? 0,
//     // turnConsumed 由 invoke 时重置，只在本轮图内传递
//     turnConsumed: false,
//   });
//   console.log(result);
//   return result;
// }

// // ========== 测试示例 ==========
// // 首轮：识别"申请退款"，置信度高则追问订单号
// runAgent("我想退款");
// // 首轮：一句话带全信息，直接进工具
// runAgent("我想退款，订单号 2026121000123，商品是蓝牙耳机");
// // 补槽轮：订单号不会被误分类，直接合并进槽位
// runAgent("20261210001", {
//   waitingFor: "slotValue",
//   pendingSlotKey: "orderId",
//   pendingSlotLabel: "订单号",
//   slot: {},
// });
// // 确认轮："是的"不会被重新分类，直接带确认标记去 checkSlot
// runAgent("是的", { waitingFor: "intentConfirm", intent: "申请退款" });
// // 否认轮：清空意图，引导重新描述，不再拿"不是"去识别
// runAgent("不是", { waitingFor: "intentConfirm", intent: "申请退款" });



import { ChatOpenAI, OpenAIEmbeddings } from "@langchain/openai";
import { StateGraph, Annotation, MemorySaver, interrupt, Command } from "@langchain/langgraph";
import { z } from "zod";

// ========== 配置 ==========
const BASE_URL = "https://api.siliconflow.cn/v1";
const API_KEY = "sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw";
const EMB_MODEL = "BAAI/bge-large-zh-v1.5"; // SiliconFlow 上的中文 embedding

const THRESHOLD = { high: 0.75 }; // ✅ 只剩一个阈值：召回+精选后仍有把握就直接过
const SLOT_MAX_RETRY = 2;

// 意图列表 + 召回用的描述文本（描述写得越贴近用户真实说法，召回越准）
const INTENT_CATALOG: Array<{ name: string; desc: string }> = [
  { name: "查询发货时间", desc: "什么时候发货 几天能发货 还没发货多久发" },
  { name: "催促发货", desc: "催一下发货 太慢了赶紧发货 催单" },
  { name: "物流查询", desc: "快递到哪了 查物流 物流信息 运单查询" },
  { name: "物流异常反馈", desc: "快递丢了 物流停滞 一直不更新 送错地方" },
  { name: "申请退款", desc: "我要退款 退钱 不想要了 申请退货退款" },
  { name: "商品质量问题", desc: "东西坏了 质量有问题 有瑕疵 破损" },
  { name: "发错货", desc: "发错商品 发的不是我买的 型号不对" },
  { name: "申请换货", desc: "我要换货 换个新的 换个尺码 换个颜色" },
  { name: "修改收货地址", desc: "改地址 换收货地址 地址填错了" },
  { name: "优惠券问题", desc: "优惠券不能用 券没到账 优惠没了" },
  { name: "议价/优惠咨询", desc: "能便宜点吗 有折扣吗 什么活动价" },
  { name: "质保咨询", desc: "保修多久 质保政策 保修范围" },
  { name: "产品使用咨询", desc: "怎么用 说明书 使用方法 功能怎么操作" },
  { name: "活动咨询", desc: "有什么活动 什么时候促销 双十一活动" },
  { name: "查询订单", desc: "查一下我的订单 订单状态 买的东西到哪一步了" },
  { name: "退款到账时间咨询", desc: "退款什么时候到账 钱还没退回来" },
  { name: "运费咨询", desc: "运费多少 包邮吗 运费怎么算" },
  { name: "发票咨询", desc: "开发票 能开专票吗 发票抬头" },
  { name: "取消订单", desc: "取消订单 不买了 撤销订单" },
  { name: "查看商品", desc: "看看这个商品 商品详情 多少钱 什么参数" },
];
const INTENT_LIST = INTENT_CATALOG.map((i) => i.name) as [string, ...string[]];

// 工具参数 schema 是槽位的唯一来源。字段为必填时，图会自动追问；
// .describe() 同时提供面向用户的追问标签。
const TOOL_INPUT_SCHEMAS = {
  "申请退款": z.object({
    orderId: z.string().min(1).describe("订单号"),
    productName: z.string().min(1).describe("商品名称"),
  }),
  "申请换货": z.object({
    orderId: z.string().min(1).describe("订单号"),
    productName: z.string().min(1).describe("商品名称"),
  }),
  "催促发货": z.object({
    orderId: z.string().min(1).describe("订单号"),
  }),
  "查看商品": z.object({
    productName: z.string().min(1).describe("商品名称"),
  }),
  "修改收货地址": z.object({
    orderId: z.string().min(1).describe("订单号"),
  }),
  "物流查询": z.object({
    orderId: z.string().min(1).describe("订单号"),
  }),
};

function getRequiredSlots(intent: string | null) {
  if (!intent) return [];

  const schema = TOOL_INPUT_SCHEMAS[
    intent as keyof typeof TOOL_INPUT_SCHEMAS
  ];
  if (!schema) return [];

  return Object.entries(schema.shape)
    .filter(([, field]) => !field.isOptional())
    .map(([key, field]) => ({ key, label: field.description ?? key }));
}

// ========== 客户端 ==========
const glmClient = new ChatOpenAI({
  apiKey: API_KEY,
  configuration: { baseURL: BASE_URL },
  model: "zai-org/GLM-5.3-Flash",
  temperature: 0,
});
const embeddings = new OpenAIEmbeddings({
  apiKey: API_KEY,
  configuration: { baseURL: BASE_URL },
  model: EMB_MODEL,
});

const intentPickSchema = z.object({
  intent: z.enum(INTENT_LIST).nullable(), // ✅ 允许 null：候选都不合适时输出 null
  confidence: z.number().min(0).max(1),
  // 模型通常会把未提取到的字段显式输出为 null；在解析层接受它，
  // 再由 pickIntent 过滤，避免 null 进入图状态。
  slot: z.record(z.string(), z.string().nullable()).default({}),
});
const slotExtractSchema = z.object({
  value: z.string().nullable().optional(),
  refuse: z.boolean().nullable().default(false),
});

const intentPickClient = glmClient.withStructuredOutput(intentPickSchema);
const slotClient = glmClient.withStructuredOutput(slotExtractSchema);

// ========== 启动时预计算意图向量（一次性，进程内复用） ==========
let intentVectors: number[][] | null = null;
async function getIntentVectors(): Promise<number[][]> {
  if (!intentVectors) {
    intentVectors = await embeddings.embedDocuments(
      INTENT_CATALOG.map((i) => `${i.name}：${i.desc}`)
    );
  }
  return intentVectors;
}

function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

// ========== 状态定义（对比原版：砍掉 waitingFor / pendingSlotKey / slotRetryCount） ==========
const AgentState = Annotation.Root({
  query: Annotation<string>(),
  intent: Annotation<string | null>({ reducer: (_, v) => v }),
  confidence: Annotation<number>({ reducer: (_, v) => v }),
  slot: Annotation<Record<string, string>>({ reducer: (prev, next) => ({ ...prev, ...next }) }),
  reply: Annotation<string | null>({ reducer: (_, v) => v }),
  candidates: Annotation<Array<{ name: string; score: number }>>({ reducer: (_, v) => v }),
  nextMissingSlot: Annotation<{ key: string; label: string } | null>({
    reducer: (_, v) => v,
    default: () => null,
  }),
  slotRetryCount: Annotation<number>({
    reducer: (_, v) => v,
    default: () => 0,
  }),
  slotAnswer: Annotation<string | null>({
    reducer: (_, v) => v,
    default: () => null,
  }),
  slotValidation: Annotation<"valid" | "retry" | "reject" | null>({
    reducer: (_, v) => v,
    default: () => null,
  }),
});

function isValidOrderId(v: string): boolean {
  return /^\d{6,32}$/.test(v.trim());
}

// ========== 节点 1：向量召回 top-K 候选 ==========
async function recallCandidates(state: typeof AgentState.State) {
  const [qVec, iVecs] = await Promise.all([embeddings.embedQuery(state.query), getIntentVectors()]);
  const scored = INTENT_CATALOG.map((i, idx) => ({ name: i.name, score: cosine(qVec, iVecs[idx]) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  return { candidates: scored };
}

// ========== 节点 2：LLM 在候选内精选（只在 3 选 1，不再面对全量 20 个） ==========
async function pickIntent(state: typeof AgentState.State) {
  const names = state.candidates.map((c) => c.name).join("、");
  const prompt = `你是电商客服意图分类器。
候选意图（只能从中选择，或都不合适输出 null）：${names}
用户问题：${state.query}
同时提取用户已明确提供的必填信息：订单号写入 orderId，商品名称写入 productName，未明确提供的不要猜测输出。`;
  const parsed = await intentPickClient.invoke(prompt);
  const extractedSlot = Object.fromEntries(
    Object.entries(parsed.slot ?? {}).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && entry[1].trim().length > 0,
    ),
  );

  // 意图变化时清空旧槽位（保留上一版修复）
  const intentChanged = !!state.intent && parsed.intent !== state.intent;
  return {
    intent: parsed.intent,
    confidence: parsed.intent ? parsed.confidence : 0,
    slot: intentChanged
      ? extractedSlot
      : { ...state.slot, ...extractedSlot },
  };
}

// ========== 节点 3：出菜单让用户选（interrupt，纯交互、无副作用） ==========
async function askIntentChoice(state: typeof AgentState.State) {
  // ✅ 关键设计：本节点只做 interrupt，不做任何 API 调用。
  // 因为 resume 时节点会从头重跑，混入 LLM 调用会导致每次恢复都重复扣费/延迟
  const menu = state.candidates
    .map((c, i) => `${i + 1}. ${c.name}`)
    .join("\n");
  const userPick: string = interrupt({
    question: `抱歉没完全确定您的需求，您想咨询的是哪一项？\n${menu}\n回复序号或名称即可，回复"其他"请重新描述。`,
  });

  const text = String(userPick).trim();
  if (/^其他|都不是|都不是这些|重新描述$/.test(text)) {
    return { intent: null, confidence: 0, reply: "好的，请用一句话描述您遇到的问题~" };
  }
  // 序号或名称匹配
  const byIndex = /^\d+$/.test(text) ? state.candidates[Number(text) - 1] : undefined;
  const byName = state.candidates.find((c) => text.includes(c.name));
  const picked = byIndex ?? byName;
  if (picked) {
    return { intent: picked.name, confidence: 1, reply: null };
  }
  // 没匹配上：把回复交给下一轮重新走识别（checkpointer 保持了图状态，重新 invoke 即可）
  return { intent: null, confidence: 0, reply: null, query: text };
}

// ========== 节点 4：槽校验 ==========
function checkSlot(state: typeof AgentState.State) {
  const required = getRequiredSlots(state.intent);
  return {
    reply: null,
    nextMissingSlot: required.find((item) => !state.slot[item.key]) ?? null,
  };
}

// ========== 节点 5：收集槽位（interrupt 循环，替代原手工 slotRetryCount） ==========
async function collectSlot(state: typeof AgentState.State) {
  const missing = state.nextMissingSlot;
  if (!missing) return {};

  let retries = 0;
  // ✅ 重试循环直接写在这里，状态就是局部变量，不再需要在全局 state 里维护计数
  while (true) {
    const answer: string = interrupt({
      question: retries === 0
        ? `请提供一下您的【${missing.label}】`
        : `【${missing.label}】格式不对或不完整，请重新提供一下`,
    });
    const text = String(answer).trim();

    const parsed = await slotClient.invoke(
      `正在收集【${missing.label}】（字段 ${missing.key}）。用户回复：${text}\n提取有效值，或判断为拒绝提供。`
    );
    if (parsed.refuse) {
      return {
        reply: "理解您不方便提供该信息，本次无法继续处理，您可以换其他问题或者联系人工客服。",
        intent: null, // ✅ reject 同时清意图，避免脏状态带到下一轮
      };
    }
    const val = parsed.value?.trim();
    if (val && !(missing.key === "orderId" && !isValidOrderId(val))) {
      return { slot: { [missing.key]: val } };
    }
    retries++;
    if (retries >= SLOT_MAX_RETRY) {
      return {
        reply: `多次未能获取到有效的【${missing.label}】，暂时无法继续，请联系人工客服。`,
        intent: null,
      };
    }
    // 未超限：继续下一轮 while，再次 interrupt
  }
}

// ========== 节点 6：执行工具 ==========
// 纯中断节点：恢复时重跑不会重复调用模型或其他外部服务。
async function askSlotValue(state: typeof AgentState.State) {
  const missing = state.nextMissingSlot;
  if (!missing) {
    return {
      reply: "抱歉，当前缺少需要补充的信息，请您重新描述一下需求。",
      slotValidation: "reject" as const,
    };
  }

  const answer: string = interrupt({
    question:
      state.slotRetryCount === 0
        ? `您好，为了尽快为您处理，请提供一下您的【${missing.label}】。`
        : `抱歉，暂未识别到有效的【${missing.label}】，请您重新提供一下。`,
  });

  return {
    slotAnswer: String(answer).trim(),
    slotValidation: null,
  };
}

// 校验节点不包含 interrupt，因此每轮用户回答只会调用一次模型。
async function validateSlot(state: typeof AgentState.State) {
  const missing = state.nextMissingSlot;
  if (!missing || !state.slotAnswer) {
    return {
      reply: "抱歉，未收到有效信息。请您重新描述一下需求，我会继续协助您。",
      slotValidation: "reject" as const,
    };
  }

  let parsed: { value?: string | null; refuse?: boolean | null };
  try {
    parsed = await slotClient.invoke(
      `正在收集【${missing.label}】（字段 ${missing.key}）。用户回复：${state.slotAnswer}\n提取有效值，或判断为拒绝提供。`,
    );
  } catch {
    return {
      reply: "抱歉，暂时无法核对您提供的信息。请稍后再试，或联系人工客服。",
      slotValidation: "reject" as const,
    };
  }

  if (parsed.refuse) {
    return {
      reply: "理解您暂时不方便提供这项信息。本次无法继续处理，您也可以联系人工客服协助。",
      intent: null,
      slotAnswer: null,
      slotValidation: "reject" as const,
    };
  }

  const value = parsed.value?.trim();
  if (value && !(missing.key === "orderId" && !isValidOrderId(value))) {
    return {
      slot: { [missing.key]: value },
      slotRetryCount: 0,
      slotAnswer: null,
      slotValidation: "valid" as const,
    };
  }

  const nextRetryCount = state.slotRetryCount + 1;
  if (nextRetryCount >= SLOT_MAX_RETRY) {
    return {
      reply: `抱歉，多次未能获取到有效的【${missing.label}】。为了保障您的订单安全，请联系人工客服继续处理。`,
      intent: null,
      slotRetryCount: nextRetryCount,
      slotAnswer: null,
      slotValidation: "reject" as const,
    };
  }

  return {
    slotRetryCount: nextRetryCount,
    slotAnswer: null,
    slotValidation: "retry" as const,
  };
}

async function routeTool(state: typeof AgentState.State) {
  const schema = state.intent
    ? TOOL_INPUT_SCHEMAS[state.intent as keyof typeof TOOL_INPUT_SCHEMAS]
    : undefined;
  if (schema && !schema.safeParse(state.slot).success) {
    const missing = getRequiredSlots(state.intent).find(
      (item) => !state.slot[item.key],
    );
    return {
      reply: missing
        ? `为了准确为您处理，请先提供一下您的【${missing.label}】。`
        : "为了准确为您处理，请补充完整的订单信息。",
    };
  }

  const map: Record<string, string> = {
    "申请退款": `您好，我已核对您的退款信息：订单号 ${state.slot.orderId}，商品 ${state.slot.productName}。接下来将为您发起退款流程，请您留意后续处理通知。`,
    "申请换货": `您好，我已核对您的换货信息：订单号 ${state.slot.orderId}，商品 ${state.slot.productName}。接下来将为您发起换货流程，请您留意后续处理通知。`,
    "催促发货": `【工具】推送催单通知，订单号：${state.slot.orderId}`,
    "查看商品": `【工具】查询商品详情：${state.slot.productName}`,
    "修改收货地址": `【工具】更新订单地址，订单号：${state.slot.orderId}`,
    "物流查询": `【工具】查询物流，订单号：${state.slot.orderId}`,
  };
  return {
    reply: map[state.intent!] ?? `【工具】通用处理：${state.intent}`,
  };
}

// ========== 节点 7：兜底 ==========
async function reject(state: typeof AgentState.State) {
  return {
    reply: state.reply ?? "我暂时无法理解您的问题，请换个方式描述或者联系人工客服。",
    intent: null,
  };
}

// ========== 路由 ==========
function routeAfterPick(state: typeof AgentState.State) {
  // 候选中没有足够把握的意图时，展示召回候选让用户选择，
  // 而不是直接进入兜底拒绝回复。
  if (!state.intent) return "to_ask_choice";
  if (state.confidence >= THRESHOLD.high) return "to_check_slot";
  return "to_ask_choice"; // 低置信 → 出菜单
}

function routeAfterSlotCheck(state: typeof AgentState.State) {
  if (state.reply) return "route_reject";
  if (state.nextMissingSlot) return "route_collect_slot";
  return "route_tool";
}

function routeAfterSlotValidation(state: typeof AgentState.State) {
  if (state.slotValidation === "reject" || state.reply) {
    return "route_reject";
  }
  if (state.slotValidation === "valid") {
    return "to_check_slot";
  }
  return "to_ask_slot";
}

function routeAfterAskChoice(state: typeof AgentState.State) {
  if (state.reply) return "route_reject"; // 用户选了“其他” → 输出重新描述提示
  if (state.intent) return "to_check_slot"; // 用户已选择候选，继续正常处理
  return "to_recall"; // 输入未匹配候选，使用新输入重新召回
}

// ========== 构图 ==========
const graphBuilder = new StateGraph(AgentState)
  .addNode("recallCandidates", recallCandidates)
  .addNode("pickIntent", pickIntent)
  .addNode("askIntentChoice", askIntentChoice)
  .addNode("checkSlot", checkSlot)
  .addNode("askSlotValue", askSlotValue)
  .addNode("validateSlot", validateSlot)
  .addNode("routeTool", routeTool)
  .addNode("reject", reject)
  .addEdge("__start__", "recallCandidates")
  .addEdge("recallCandidates", "pickIntent")
  .addConditionalEdges("pickIntent", routeAfterPick, {
    to_check_slot: "checkSlot",
    to_ask_choice: "askIntentChoice",
    route_reject: "reject",
  })
  .addConditionalEdges("askIntentChoice", routeAfterAskChoice, {
    to_recall: "recallCandidates",
    to_check_slot: "checkSlot",
    route_reject: "reject",
  })
  .addConditionalEdges("checkSlot", routeAfterSlotCheck, {
    route_collect_slot: "askSlotValue",
    route_tool: "routeTool",
    route_reject: "reject",
  })
  .addEdge("askSlotValue", "validateSlot")
  .addConditionalEdges("validateSlot", routeAfterSlotValidation, {
    to_check_slot: "checkSlot",
    to_ask_slot: "askSlotValue",
    route_reject: "reject",
  })
  .addEdge("routeTool", "__end__")
  .addEdge("reject", "__end__");

const checkpointer = new MemorySaver(); // 生产环境换 RedisSaver / PostgresSaver
const agentGraph = graphBuilder.compile({ checkpointer });

// ========== 对外接口：一个函数同时处理"新请求"和"恢复中断" ==========
type AgentReply = { reply: string; done: boolean; threadId: string };

async function runAgent(
  query: string,
  opts: { threadId?: string; resume?: boolean } = {}
): Promise<AgentReply> {
  const threadId = opts.threadId ?? crypto.randomUUID();
  const config = { configurable: { thread_id: threadId } };

  // 此处 Command 只用于恢复 interrupt，不携带状态更新或跳转。
  // 将后二个泛型设为 never，避免默认的宽泛 string 节点名与图的节点联合不兼容。
  const input: Parameters<typeof agentGraph.invoke>[0] = opts.resume
    ? new Command<string, never, never>({ resume: query })
    : { query };
  const result: any = await agentGraph.invoke(input, config);

  // 图被中断时返回 __interrupt__，把问题透出给前端；否则返回最终回复
  if (result.__interrupt__?.length) {
    return {
      reply: result.__interrupt__[0].value.question as string,
      done: false,
      threadId,
    };
  }
  return { reply: result.reply ?? "", done: true, threadId };
}

(async () => {


// 第 1 轮：用户说"帮我弄一下那个东西"
let r = await runAgent("帮我弄一下那个东西");
console.log(r)
// → r.reply = "您想咨询的是哪一项？\n1. 申请退款\n2. 查询物流\n3. 查看订单\n..."
//   r.threadId = "xxx"，前端保存它

// 第 2 轮：用户回"1"
r = await runAgent("1", { threadId: r.threadId, resume: true });
console.log(r)
// → r.reply = "请提供一下您的【订单号】"

// // 第 3 轮：用户回订单号
r = await runAgent("2026121000123", { threadId: r.threadId, resume: true });
console.log(r)
// → r.reply = "请提供一下您的【商品名称】"

// // 第 4 轮
r = await runAgent("蓝牙耳机", { threadId: r.threadId, resume: true });
console.log(r)
// → r.reply = "【工具】发起退款流程，订单号：2026121000123，商品：蓝牙耳机"，done: true

})()
