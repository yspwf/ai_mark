// import { StateSchema, MessagesValue } from "@langchain/langgraph";
// import * as z from "zod";

// export const TurnUnderstanding = z.object({
//   intents: z.array(
//     z.enum([
//       "query_order",
//       "provide_order_id",
//       "order_help",
//       "new_question",
//       "continue_order",
//       "cancel",
//       "handoff",
//       "greeting",
//       "unsupported",
//       "frustrated",
//       "capabilities",
//       "unclear",
//       "needs_tools"
//     ])
//   ),
//   orderIdCandidate: z.string().optional(),
//   summary: z.string(),
// });
// export type TurnUnderstandingType = z.infer<typeof TurnUnderstanding>;

// export const ActionEnum = z.enum([
//   "ask_order",
//   "help_order",
//   "query_order",
//   "answer_new",
//   "resume_order",
//   "cancel",
//   "handoff",
//   "chat",
//   "clarify",
//   "honest_decline",
//   "apologize",
//   "introduce_capabilities",
//   "use_tools"
// ]);
// export type ActionType = z.infer<typeof ActionEnum>;

// export const OrderResultSchema = z.object({
//   status: z.enum(["found", "not_found", "forbidden", "error"]),
//   orderId: z.string(),
//   orderStatus: z.string().optional(),
//   updatedAt: z.string().optional(),
// });

// export const CSState = new StateSchema({
//   messages: MessagesValue,
//   /** 本轮 LLM 理解结果（每轮覆盖） */
//   turn: TurnUnderstanding.optional(),
//   /** 澄清状态机核心：null=无等待；"order_id"=正在等订单号 */
//   awaiting: z.nullable(z.literal("order_id")).default(null),
//   /** 原查询是否因换话题而暂停 */
//   queryPaused: z.boolean().default(false),
//   /** 已追问订单号几轮 */
//   askRounds: z.number().default(0),
//   /** 连续 unclear 几轮（clarify 话术三档递进） */
//   clarifyRounds: z.number().default(0),
//   /** 连续换话题几次（第 2 次起不再拉回） */
//   offTopicCount: z.number().default(0),
//   /** ★ 连续不满次数（第 2 次起收口不推销） */
//   frustratedCount: z.number().default(0),
//   /** ★ 连续能力拒绝次数（第 2 次起不再推销功能） */
//   declineCount: z.number().default(0),
//   /** 本轮程序决策出的动作 */
//   action: ActionEnum.optional(),
//   /** 订单查询的结构化事实（唯一来源，respond 只能引用它） */
//   orderResult: OrderResultSchema.optional(),
// });

// export type CSStateType = typeof CSState.State;


import { StateSchema, MessagesValue } from "@langchain/langgraph";
import * as z from "zod";

export const TurnUnderstanding = z.object({
  intents: z.array(
    z.enum([
      "query_order",
      "provide_order_id",
      "order_help",
      "new_question",
      "continue_order",
      "cancel",
      "handoff",
      "greeting",
      "unsupported",
      "frustrated",
      "capabilities",
      "needs_tools",
      "write_request", // ★ 用户请求代办写操作（退单申请/改地址）
      "confirm_write", // ★ 用户确认（或否定）待执行的写操作
      "unclear",
    ])
  ),
  orderIdCandidate: z.string().optional(),
  summary: z.string(),
});
export type TurnUnderstandingType = z.infer<typeof TurnUnderstanding>;

export const ActionEnum = z.enum([
  "ask_order",
  "help_order",
  "query_order",
  "answer_new",
  "resume_order",
  "cancel",
  "handoff",
  "chat",
  "clarify",
  "honest_decline",
  "apologize",
  "introduce_capabilities",
  "use_tools",
  "write_confirm", // ★ 规划写操作 + 请求确认（不执行）
  "execute_write", // ★ 用户确认后执行（不挂 retry）
]);

export type ActionType = z.infer<typeof ActionEnum>;

export const OrderResultSchema = z.object({
  status: z.enum(["found", "not_found", "forbidden", "error"]),
  orderId: z.string(),
  orderStatus: z.string().optional(),
  updatedAt: z.string().optional(),
});

/** ★ 待确认的写操作。id 即幂等键：计划生成时创建，执行/重试/重发都用它去重 */
export const PendingWriteSchema = z.object({
  id: z.string(),
  toolName: z.string(),
  args: z.record(z.string(), z.unknown()),
  /** 给用户看的确认文案依据（含关键参数） */
  summary: z.string(),
  createdAt: z.string(),
});
export type PendingWrite = z.infer<typeof PendingWriteSchema>;

/** ★ 写操作回执：执行后写回 state，是 compose 引用回执事实的唯一来源 */
export const WriteReceiptSchema = z.object({
  receiptId: z.string(),
  toolName: z.string(),
  status: z.string(),
  orderId: z.string().optional(),
  finishedAt: z.string(),
  /** true = 命中幂等键，本次没有真正重复执行 */
  deduped: z.boolean(),
});
export type WriteReceipt = z.infer<typeof WriteReceiptSchema>;

export const CSState = new StateSchema({
  messages: MessagesValue,
  turn: TurnUnderstanding.optional(),
  /** 澄清状态机核心：null=无等待；"order_id"=等订单号；"write_confirm"=等写操作确认 */
  awaiting: z.nullable(z.enum(["order_id", "write_confirm"])).default(null),
  queryPaused: z.boolean().default(false),
  askRounds: z.number().default(0),
  clarifyRounds: z.number().default(0),
  offTopicCount: z.number().default(0),
  frustratedCount: z.number().default(0),
  declineCount: z.number().default(0),
  action: ActionEnum.optional(),
  orderResult: OrderResultSchema.optional(),
  /** ★ 待确认写操作（nullable：用 null 显式清空） */
  pendingWrite: PendingWriteSchema.nullable().default(null),
  /** ★ 最近一次写操作回执 */
  writeReceipt: WriteReceiptSchema.nullable().default(null),
  writeIntent: z.object({ toolName: z.string() }).nullable().default(null),
});

export type CSStateType = typeof CSState.State;
