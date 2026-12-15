// import { HumanMessage } from "@langchain/core/messages";
// import type { CSStateType } from "./state";
// import { graph } from "./graph";

// export type TurnResult = {
//   display: string;
//   awaiting: "order_id" | null;
//   queryPaused: boolean;
//   state: CSStateType;              // ★ 新增：完整账本快照，CLI 用这个
// };

// export async function invokeTurn(
//   threadId: string,
//   userInput: string,
//   g: typeof graph = graph
// ): Promise<TurnResult> {
//   const config = { configurable: { thread_id: threadId } };
//   const before = await g.getState(config);
//   const msgCount = before.values.messages?.length ?? 0;

//   await g.invoke({ messages: [new HumanMessage(userInput)] }, config);

//   const after = (await g.getState(config)).values as CSStateType;
//   const newAi = after.messages.slice(msgCount).filter((m) => m.getType() === "ai");
//   return {
//     display: String(newAi.at(-1)?.content ?? ""),
//     awaiting: after.awaiting,
//     queryPaused: after.queryPaused,
//     state: after,
//   };
// }


import { AIMessage, HumanMessage } from "@langchain/core/messages";
import type { CSStateType } from "./state";

/** 结构类型：真图（graph-live）和测试图都满足，turn-client 不依赖任何具体实例 */
export type ChatGraph = {
  invoke: (input: { messages: unknown[] }, config: object) => Promise<unknown>;
  getState: (config: object) => Promise<{ values: CSStateType }>;
};

export type TurnResult = {
  display: string;
  awaiting: CSStateType["awaiting"]; // ★ 类型拓宽：order_id | write_confirm | null
  queryPaused: boolean;
  state: CSStateType;
};

export async function invokeTurn(
  threadId: string,
  userInput: string,
  g: ChatGraph // ★ 必传，无默认值——测试忘了传会直接编译报错，而不是悄悄打真 LLM
): Promise<TurnResult> {
  const config = { configurable: { thread_id: threadId } };
  const before = await g.getState(config);
  const msgCount = before.values.messages?.length ?? 0;
  await g.invoke({ messages: [new HumanMessage(userInput)] }, config);
  const after = (await g.getState(config)).values;
  // ★ display 跳过带 s 的中间 AIMessage（content 为空），只取真正的最终回复
  const newAi = after.messages
    .slice(msgCount)
    .filter(
      (m) => m.getType() === "ai" && !((m as AIMessage).tool_calls?.length)
    );
  // ★ 修复：一轮可能产出多条 AI 消息（回执 + 队列跟进等），全部按序拼接。
  //   只取最后一条会把回执吞掉——用户永远看不到自己的受理号
  const display = newAi
    .map((m) => String(m.content ?? "").trim())
    .filter((t) => t !== "")
    .join("\n\n");
  return {
    display: display || "(无回复)",
    awaiting: after.awaiting,
    queryPaused: after.queryPaused,
    state: after,
  };
}
