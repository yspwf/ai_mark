import { z } from "zod";
import { llm } from "./llm";

/**
 * LLM 只能从这个封闭枚举中选择，输出空间受控。
 * 这是第 3 层语义兜底，仅在关键词和正则都未命中时调用。
 */
export const RESUME_INTENT_SCHEMA = z.object({
  intent: z
    .enum(["order_id", "handoff", "cancel", "off_topic", "unclear"])
    .describe("用户这条回复的控制意图"),
  orderId: z
    .string()
    .nullable()
    .describe("当 intent=order_id 时抽取的订单号；其他情况为 null"),
  ack: z
    .string()
    .nullable()
    .describe(
      "当 intent=off_topic 时生成的一句回应，其他情况为 null。" +
        "结构：先回应用户的问题，再给一个可行的建议，不超过40字。" +
        "能指引的给具体建议；涉及具体业务数据（物流时效/退款金额）则不回答。"
    ),
});
export type ResumeIntent = z.infer<typeof RESUME_INTENT_SCHEMA>;

const RESUME_PROMPT = `你在客服对话的"订单号澄清"环节，系统正在等待用户提供订单号，用户发来了一条回复。
请判断这条回复的控制意图，并在必要时生成一句有帮助的回应（ack）。

【意图判断标准】
- order_id：用户提供了订单号，即使格式不规范（如"单号是123456"）也算，并抽取出来
- handoff：用户明确表达想找人工客服（如"给我找个人工""让真人来"）
- cancel：用户明确表达想放弃或结束当前查询（如"先不查了""下次再说"）
  注意："算了还是查吧，单号是XX"是继续查询，不是 cancel
- off_topic：用户没有提供订单号，而是问了别的问题或提出了别的困难。
  包括两类：
  a) 闲聊/无关问题：天气、笑话、新闻等
  b) 操作求助："我找不到订单号""订单号在哪看"等
- unclear：确实无法理解用户意图

【ack 生成规则（仅 off_topic 时）】
- 结构：先回应用户的问题，再给一个可行的建议，总共不超过40字
- 问天气 → 说明无法查询实时天气 + 建议查看天气 App
  示例："实时天气我这边查不了，建议打开天气 App 看看～"
- 说找不到订单号 → 告知可在购物平台"我的订单"或下单短信中查找
  示例："您可以在购物平台的「我的订单」或下单短信里找到订单号～"
- 涉及具体业务数据（物流时效、退款金额、政策细节）→ 不回答，
  表示需要提供订单号后才能处理，不要编造任何业务信息
- 语气自然口语化，不要用"抱歉我无法处理"这类机械措辞开头
- ack 之后系统会自动追加"是否继续查询/转人工"的引导，所以 ack 里不要自己再问

只输出结构化结果，不要输出解释。`;

const classifier = llm.withStructuredOutput(RESUME_INTENT_SCHEMA);

/**
 * 澄清恢复输入的 LLM 分类。
 * 失败时返回 null，由调用方降级到规则版追问，流程不中断。
 */
export async function classifyResume(
  input: string,
  question: string
): Promise<ResumeIntent | null> {
  try {
    const result = await classifier.invoke([
      { role: "system", content: RESUME_PROMPT },
      {
        role: "user",
        content: `系统刚才的问题：${question}\n用户的回复：${input}`,
      },
    ]);
    // 上线后观测：触发率 / 标签分布 / 降级率
    console.log(
      "[resume-classify]",
      JSON.stringify({ input: input.slice(0, 30), ...result })
    );
    return result;
  } catch (err) {
    console.error("[classifyResume] LLM 分类失败，降级到规则:", err);
    return null;
  }
}
