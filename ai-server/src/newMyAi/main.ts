// P1 tracing：LangSmith 通过环境变量自动启用，无需改代码
// export LANGCHAIN_TRACING_V2=true
// export LANGCHAIN_API_KEY=ls__...
// export LANGCHAIN_PROJECT=ecommerce-support
import { StateGraph, MemorySaver, END, START } from "@langchain/langgraph";
import { HumanMessage } from "@langchain/core/messages";
import { SupportState } from "./state";
import {
  classifyIntentNode, slotCheckNode, executeToolNode,
  finalizeNode, clarifyNode, fallbackHandoffNode,
  outOfScopeNode,                                    // ← 新增
} from "./nodes.js";

// 纯枚举分发
function routeByIntent(state: typeof SupportState.State) {
  return state.nextNode;
}

function routeBySlotDecision(state: typeof SupportState.State) {
  switch (state.routeDecision) {
    case "complete": return "executeTool";
    case "handoff": return "fallbackHandoff";
    default: return END;
  }
}

export const graph = new StateGraph(SupportState)
  .addNode("classifyIntent", classifyIntentNode)
  .addNode("slotCheck", slotCheckNode)
  .addNode("executeTool", executeToolNode)
  .addNode("finalize", finalizeNode)
  .addNode("clarify", clarifyNode)
  .addNode("fallbackHandoff", fallbackHandoffNode)
  .addNode("outOfScope", outOfScopeNode)             // ← 新增
  .addEdge(START, "classifyIntent")
  .addConditionalEdges("classifyIntent", routeByIntent, {
    slotCheck: "slotCheck",
    finalize: "finalize",
    clarify: "clarify",
    outOfScope: "outOfScope",                        // ← 新增
  })
  .addConditionalEdges("slotCheck", routeBySlotDecision, {
    executeTool: "executeTool",
    fallbackHandoff: "fallbackHandoff",
    [END]: END,
  })
  .addEdge("executeTool", "finalize")
  .addEdge("finalize", END)
  .addEdge("clarify", END)
  .addEdge("fallbackHandoff", END)
  .addEdge("outOfScope", END)                        // ← 新增
  .compile({ checkpointer: new MemorySaver() });

async function chat(threadId: string, userInput: string) {
  const config = { configurable: { thread_id: threadId } };
  const result = await graph.invoke(
    { messages: [new HumanMessage(userInput)], threadId },
    config
  );
  console.log(`\n[${threadId}] 用户: ${userInput}`);
  console.log(`[${threadId}] 客服: ${result.finalResponse}`);
  return result;
}

async function main() {
  // 场景 1：正常投诉补全
  console.log("=== 场景 1：投诉补全流程 ===");
  await chat("t1", "订单被扣了两笔，我要投诉");
  await chat("t1", "订单号 SO20261227，扣了 299 和 299");

  // 场景 2：意图漂移防护（第 2 轮只回订单号）
  console.log("\n=== 场景 2：意图漂移防护 ===");
  await chat("t2", "我要退款");
  await chat("t2", "SO20261227");

  // 场景 3：追问上限兜底
  console.log("\n=== 场景 3：追问上限兜底转人工 ===");
  await chat("t3", "我要投诉");
  await chat("t3", "不知道");
  await chat("t3", "真的不知道");
  await chat("t3", "还是不知道"); // 第 4 轮触发兜底

  // 场景 4：槽位格式校验
  console.log("\n=== 场景 4：槽位格式校验 ===");
  await chat("t4", "我要投诉");
  await chat("t4", "订单号 12345，扣了 abc"); // 两个字段都非法
}

main().catch(console.error);