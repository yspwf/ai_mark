import { trimMessages } from "@langchain/core/messages";
import type { BaseMessage } from "@langchain/core/messages";
import { CONFIG } from "./config.js";
import { llm } from "./llm.js";

/**
 * 内存窗口：strategy "last" 保留末尾，
 * startOn "human" 保证历史从用户消息开始，
 * endOn ["human", "tool"] 防止截断 tool_call 与 tool 结果的配对。
 * tokenCounter 使用模型自身，保证计数与实际调用一致。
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