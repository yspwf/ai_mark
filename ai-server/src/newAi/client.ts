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


// import { AIMessage, BaseMessage, HumanMessage } from "@langchain/core/messages";
// import type { CSStateType } from "./state";

// type ThreadConfig = {
//   configurable: { thread_id: string };
//   streamMode?: "updates";
// };

// type GraphUpdate = Record<string, Partial<CSStateType>>;

// /** 结构类型：真图（graph-live）和测试图都满足，turn-client 不依赖任何具体实例 */
// export type ChatGraph = {
//   invoke: (input: { messages: BaseMessage[] }, config: object) => Promise<unknown>;
//   getState: (config: object) => Promise<{ values: CSStateType }>;
//   stream: (
//     input: { messages: BaseMessage[] },
//     config: ThreadConfig
//   ) => Promise<AsyncIterable<GraphUpdate>>;
// };

// export type TurnResult = {
//   display: string;
//   awaiting: CSStateType["awaiting"]; // ★ 类型拓宽：order_id | write_confirm | null
//   queryPaused: boolean;
//   state: CSStateType;
// };

// export async function invokeTurn(
//   threadId: string,
//   userInput: string,
//   g: ChatGraph // ★ 必传，无默认值——测试忘了传会直接编译报错，而不是悄悄打真 LLM
// ): Promise<TurnResult> {
//   const config = { configurable: { thread_id: threadId } };
//   const before = await g.getState(config);
//   const msgCount = before.values.messages?.length ?? 0;
//   await g.invoke({ messages: [new HumanMessage(userInput)] }, config);
//   const after = (await g.getState(config)).values;
//   // ★ display 跳过带 s 的中间 AIMessage（content 为空），只取真正的最终回复
//   const newAi = after.messages
//     .slice(msgCount)
//     .filter(
//       (m) => m.getType() === "ai" && !((m as AIMessage).tool_calls?.length)
//     );
//   // ★ 修复：一轮可能产出多条 AI 消息（回执 + 队列跟进等），全部按序拼接。
//   //   只取最后一条会把回执吞掉——用户永远看不到自己的受理号
//   const display = newAi
//     .map((m) => String(m.content ?? "").trim())
//     .filter((t) => t !== "")
//     .join("\n\n");
//   return {
//     display: display || "(无回复)",
//     awaiting: after.awaiting,
//     queryPaused: after.queryPaused,
//     state: after,
//   };
// }


// export async function invokeTurnStream(
//   threadId: string,
//   userInput: string,
//   g: ChatGraph,
//   onDelta: (text: string, done: boolean) => void // ★ SSE 回调
// ): Promise<TurnResult> {
//   const config = { configurable: { thread_id: threadId } };
//   const before = await g.getState(config);
//   const msgCount = before.values.messages?.length ?? 0;

//   // updates 模式：每个节点跑完推一次该节点的 state 增量。
//   // 内部 LLM 调用（understand/planner）不会以 token 形式出现——
//   // 它们的产物只体现在 state 字段里，display 层只看 messages
//   for await (const update of await g.stream(
//     { messages: [new HumanMessage(userInput)] },
//     { ...config, streamMode: "updates" }
//   )) {
//     const delta = Object.values(update)[0] as Partial<CSStateType> | undefined;
//     for (const m of delta?.messages ?? []) {
//       if (m.getType() !== "ai") continue;
//       const text = String(m.content ?? "").trim();
//       if (text) onDelta(text, false); // ★ 回执、队列推进消息在此逐条到达
//     }
//   }

//   // ★ 流完后取最终态：awaiting/账本必须以完整 state 为准，
//   // 不能从流中间拼（decide 的记账字段在流里看不全）
//   const after = (await g.getState(config)).values;
//   return {
//     display: after.messages
//       .slice(msgCount)
//       .filter((m) => m.getType() === "ai")
//       .map((m) => String(m.content ?? "").trim())
//       .filter((t) => t !== "")
//       .join("\n\n") || "(无回复)",
//     awaiting: after.awaiting,
//     queryPaused: after.queryPaused,
//     state: after,
//   };
// }



// // client.ts
// export async function invokeTurnWithRetry(
//   threadId: string,
//   userInput: string,
//   g: ChatGraph,
//   maxRetries = 1   // ★ 轮级重试要保守：图一次跑多个 LLM 调用，重试成本是模型级的数倍
// ): Promise<TurnResult> {
//   const config = { configurable: { thread_id: threadId } };
//   let lastErr: unknown;

//   for (let attempt = 0; attempt <= maxRetries; attempt++) {
//     const before = (await g.getState(config)).values;
//     const msgCount = before.messages?.length ?? 0;

//     try {
//       return await invokeTurn(threadId, userInput, g);  // 或 invokeTurnStream
//     } catch (e) {
//       lastErr = e;
//       // ★ 关键前置检查：失败后看 state 有没有推进
//       const after = (await g.getState(config)).values;
//       const stateAdvanced = (after.messages?.length ?? 0) > msgCount
//         || after.awaiting !== before.awaiting;

//       if (stateAdvanced) {
//         // 图在中途真实推进过（部分节点已提交）——★ 禁止整轮重试，
//         // 会重复追加 human 消息/重复跑已完成的节点。
//         // 有 checkpointer 时正确姿势是断点续跑，不是重新 invoke
//         throw new Error(
//           `本轮执行中断但状态已部分写入，勿整轮重试。原因: ${e instanceof Error ? e.message : e}`
//         );
//       }
//       // state 未动 = 干净失败，可以安全重试
//       if (attempt < maxRetries) {
//         const delayMs = 2 ** attempt * 1000;
//         console.warn(`[轮级重试] ${delayMs}ms 后第 ${attempt + 1} 次重试`);
//         await new Promise((r) => setTimeout(r, delayMs));
//         continue;
//       }
//     }
//   }
//   throw new Error(`调用失败，已重试 ${maxRetries} 次。最终原因: ${
//     lastErr instanceof Error ? lastErr.message : lastErr
//   }`);
// }


import { AIMessage, BaseMessage, HumanMessage } from "@langchain/core/messages";
import { resetLlmCounter, getLlmCalls } from "./brain";
import type { CSStateType, DispatchSource } from "./state";

type ThreadConfig = {
  configurable: { thread_id: string };
  streamMode?: "updates";
};
type GraphUpdate = Record<string, Partial<CSStateType>>;

/** 结构类型：真图（graph-live）和测试图都满足，turn-client 不依赖任何具体实例 */
export type ChatGraph = {
  invoke: (input: { messages: BaseMessage[] }, config: object) => Promise<unknown>;
  getState: (config: object) => Promise<{ values: CSStateType }>;
  stream: (
    input: { messages: BaseMessage[] },
    config: ThreadConfig
  ) => Promise<AsyncIterable<GraphUpdate>>;
};

export type TurnResult = {
  display: string;
  awaiting: CSStateType["awaiting"];
  queryPaused: boolean;
  state: CSStateType;
  src: DispatchSource | undefined; // ★ 本轮路由由哪层决定：rule/state/llm
  llmCalls: number;                // ★ 本轮真实 LLM 调用次数
};

export async function invokeTurn(
  threadId: string,
  userInput: string,
  g: ChatGraph // 必传——测试忘了传会直接编译报错，而不是悄悄打真 LLM
): Promise<TurnResult> {
  const config = { configurable: { thread_id: threadId } };
  resetLlmCounter(); // ★ 每轮归零，必须在调图之前
  const before = await g.getState(config);
  const msgCount = before.values.messages?.length ?? 0;
  await g.invoke({ messages: [new HumanMessage(userInput)] }, config);
  const after = (await g.getState(config)).values;
  const newAi = after.messages
    .slice(msgCount)
    .filter(
      (m) => m.getType() === "ai" && !((m as AIMessage).tool_calls?.length)
    );
  const display = newAi
    .map((m) => String(m.content ?? "").trim())
    .filter((t) => t !== "")
    .join("\n\n");
  return {
    display: display || "(无回复)",
    awaiting: after.awaiting,
    queryPaused: after.queryPaused,
    state: after,
    src: after.dispatchSource,
    llmCalls: getLlmCalls(), // ★ return 前读（下一轮会重置）
  };
}

export async function invokeTurnStream(
  threadId: string,
  userInput: string,
  g: ChatGraph,
  onDelta: (text: string, done: boolean) => void // SSE 回调
): Promise<TurnResult> {
  const config = { configurable: { thread_id: threadId } };
  resetLlmCounter(); // ★
  const before = await g.getState(config);
  const msgCount = before.values.messages?.length ?? 0;
  for await (const update of await g.stream(
    { messages: [new HumanMessage(userInput)] },
    { ...config, streamMode: "updates" }
  )) {
    const delta = Object.values(update)[0] as Partial<CSStateType> | undefined;
    for (const m of delta?.messages ?? []) {
      if (m.getType() !== "ai") continue;
      const text = String(m.content ?? "").trim();
      if (text) onDelta(text, false);
    }
  }
  onDelta("", true); // ★ 补：流结束的收尾信号（原实现是死参数，SSE 前端需要它判断流完）
  const after = (await g.getState(config)).values;
  return {
    display:
      after.messages
        .slice(msgCount)
        .filter((m) => m.getType() === "ai")
        .map((m) => String(m.content ?? "").trim())
        .filter((t) => t !== "")
        .join("\n\n") || "(无回复)",
    awaiting: after.awaiting,
    queryPaused: after.queryPaused,
    state: after,
    src: after.dispatchSource,
    llmCalls: getLlmCalls(),
  };
}

// client.ts
export async function invokeTurnWithRetry(
  threadId: string,
  userInput: string,
  g: ChatGraph,
  maxRetries =  1 // 轮级重试要保守：图一次跑多个 LLM 调用，重试成本是模型级的数倍
): Promise<TurnResult> {
  const config = { configurable: { thread_id: threadId } };
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const before = (await g.getState(config)).values;
    const msgCount = before.messages?.length ?? 0;
    try {
      return await invokeTurn(threadId, userInput, g);
    } catch (e) {
      lastErr = e;
      // ★ 关键前置检查：失败后看 state 有没有推进
      const after = (await g.getState(config)).values;
      const stateAdvanced =
        (after.messages?.length ?? 0) > msgCount || after.awaiting !== before.awaiting;
      if (stateAdvanced) {
        // 图在中途真实推进过——禁止整轮重试，会重复追加 human 消息/重跑已完成节点
        throw new Error(
          `本轮执行中断但状态已部分写入，勿整轮重试。原因: ${
            e instanceof Error ? e.message : e
          }`
        );
      }
      if (attempt < maxRetries) {
        const delayMs = 2 ** attempt * 1000;
        console.warn(`[轮级重试] ${delayMs}ms 后第 ${attempt + 1} 次重试`);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
    }
  }
  throw new Error(
    `调用失败，已重试 ${maxRetries} 次。最终原因: ${
      lastErr instanceof Error ? lastErr.message : lastErr
    }`
  );
}
