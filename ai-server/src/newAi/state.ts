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
      "unclear",
      "needs_tools"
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
  "use_tools"
]);
export type ActionType = z.infer<typeof ActionEnum>;

export const OrderResultSchema = z.object({
  status: z.enum(["found", "not_found", "forbidden", "error"]),
  orderId: z.string(),
  orderStatus: z.string().optional(),
  updatedAt: z.string().optional(),
});

export const CSState = new StateSchema({
  messages: MessagesValue,
  /** 本轮 LLM 理解结果（每轮覆盖） */
  turn: TurnUnderstanding.optional(),
  /** 澄清状态机核心：null=无等待；"order_id"=正在等订单号 */
  awaiting: z.nullable(z.literal("order_id")).default(null),
  /** 原查询是否因换话题而暂停 */
  queryPaused: z.boolean().default(false),
  /** 已追问订单号几轮 */
  askRounds: z.number().default(0),
  /** 连续 unclear 几轮（clarify 话术三档递进） */
  clarifyRounds: z.number().default(0),
  /** 连续换话题几次（第 2 次起不再拉回） */
  offTopicCount: z.number().default(0),
  /** ★ 连续不满次数（第 2 次起收口不推销） */
  frustratedCount: z.number().default(0),
  /** ★ 连续能力拒绝次数（第 2 次起不再推销功能） */
  declineCount: z.number().default(0),
  /** 本轮程序决策出的动作 */
  action: ActionEnum.optional(),
  /** 订单查询的结构化事实（唯一来源，respond 只能引用它） */
  orderResult: OrderResultSchema.optional(),
  pendingWrite: PendingWriteSchema.nullable().default(null),
  writeReceipt: WriteReceiptSchema.nullable().default(null),
});

export type CSStateType = typeof CSState.State;
