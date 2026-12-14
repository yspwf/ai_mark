import { HumanMessage } from "@langchain/core/messages";
import type { CSStateType } from "./state";
import { graph } from "./graph";

export type TurnResult = {
  display: string;
  awaiting: "order_id" | null;
  queryPaused: boolean;
  state: CSStateType;              // ★ 新增：完整账本快照，CLI 用这个
};

export async function invokeTurn(
  threadId: string,
  userInput: string,
  g: typeof graph = graph
): Promise<TurnResult> {
  const config = { configurable: { thread_id: threadId } };
  const before = await g.getState(config);
  const msgCount = before.values.messages?.length ?? 0;

  await g.invoke({ messages: [new HumanMessage(userInput)] }, config);

  const after = (await g.getState(config)).values as CSStateType;
  const newAi = after.messages.slice(msgCount).filter((m) => m.getType() === "ai");
  return {
    display: String(newAi.at(-1)?.content ?? ""),
    awaiting: after.awaiting,
    queryPaused: after.queryPaused,
    state: after,
  };
}
