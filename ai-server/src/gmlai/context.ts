import { trimMessages } from "@langchain/core/messages";
import type { BaseMessage } from "@langchain/core/messages";
import { CONFIG } from "./config";
import { llm } from "./llm";

/**
 * 内存窗口：strategy "last" 保留末尾，
 * startOn "human" 保证历史从用户消息开始，
 * endOn ["human", "tool"] 防止截断 tool_call 与 tool 结果的配对。
 *
 * 注意：tokenCounter 使用模型自带的近似计数，对中文有偏差，
 * 实际裁剪位置可能比 contextMaxTokens 偏早或偏晚。
 * 如需精确控制，可换成与模型一致的 tokenizer。
 */
export async function getTrimmedHistory(
  messages: BaseMessage[],
  maxTokens: number = CONFIG.contextMaxTokens
): Promise<BaseMessage[]> {
  return trimMessages(messages, {
    strategy: "last",
    maxTokens,
    startOn: "human",
    endOn: ["human", "tool"],
    tokenCounter: llm,
  });
}
