import { HumanMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import { graph } from "./graph";
import type { CSStateType } from "./state";

/**
 * 修复：不再由调用方手工传入 interrupted 标志，
 * 而是从 checkpoint 快照自动检测当前 thread 是否处于中断等待态，
 * 避免调用方传错导致"把 resume 当新消息"或反之。
 */
export async function invokeTurn(
  input: string,
  config: { configurable: { thread_id: string } }
): Promise<CSStateType> {
  const snapshot = await graph.getState(config);
  const interrupted =
    (snapshot.tasks ?? []).some((t) => (t.interrupts?.length ?? 0) > 0) ||
    (snapshot.next?.length ?? 0) > 0;

  return interrupted
    ? graph.invoke(new Command({ resume: input }), config)
    : graph.invoke({ messages: [new HumanMessage(input)] }, config);
}
