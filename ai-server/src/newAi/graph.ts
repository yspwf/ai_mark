// import { StateGraph, START, MemorySaver } from "@langchain/langgraph";
// import { CSState } from "./state";
// import { createNodes } from "./nodes";
// import { createRealBrain } from "./brain";
// import { llm } from "./llm";
// import { afterUnderstand, actionRoute, actionEdges } from "./routes";

// /**
//  * 图结构：每轮用户输入都是一次完整执行，没有 interrupt、没有节点内循环。
//  *   START → understand（LLM 理解）→ decide（程序决策+记账）→ 行为节点 → END
//  * "跨轮得体"的账本保存在 state 计数器中，由 checkpointer 持久化。
//  */
// export function buildGraph(brain = createRealBrain(llm)) {
//   const nodes = createNodes(brain);
//   const retry = { retryPolicy: { maxAttempts: 2 } };

//   return new StateGraph(CSState)
//     .addNode("understand", nodes.understand, retry)
//     .addNode("decide", nodes.decide)
//     .addNode("ask_order", nodes.askOrder, retry)
//     .addNode("help_order", nodes.helpOrder, retry)
//     .addNode("query_order", nodes.queryOrder, retry)
//     .addNode("answer_new", nodes.answerNew, retry)
//     .addNode("resume_order", nodes.resumeOrder, retry)
//     .addNode("cancel", nodes.cancel, retry)
//     .addNode("handoff", nodes.handoff, retry)
//     .addNode("chat", nodes.chat, retry)
//     .addNode("clarify", nodes.clarify, retry)
//     .addNode("honest_decline", nodes.honestDecline, retry)
//     .addNode("apologize", nodes.apologize, retry)
//     .addNode("introduce_capabilities", nodes.introduceCapabilities, retry)
//     .addNode("use_tools", nodes.useTools, retry)
//     .addEdge(START, "understand")
//     .addConditionalEdges("understand", afterUnderstand, { decide: "decide" })
//     .addConditionalEdges("decide", actionRoute, actionEdges)
//     .compile({ checkpointer: new MemorySaver() });
// }

// export const graph = buildGraph();


// import { StateGraph, START, MemorySaver } from "@langchain/langgraph";
// import { CSState } from "./state";
// import { createNodes } from "./node1";
// import { createRealBrain } from "./brain1";
// import { llm } from "./llm";
// import { afterUnderstand, actionRoute, actionEdges } from "./routes";

// /**
//  * 图结构：每轮用户输入都是一次完整执行，没有 interrupt、没有节点内循环。
//  * START → understand → decide → 行为节点 → END
//  */
// export function buildGraph(brain = createRealBrain(llm)) {
//   const nodes = createNodes(brain);
//   const retry = { retryPolicy: { maxAttempts: 2 } };
//   return new StateGraph(CSState)
//     .addNode("understand", nodes.understand, retry)
//     .addNode("decide", nodes.decide)
//     .addNode("ask_order", nodes.askOrder, retry)
//     .addNode("help_order", nodes.helpOrder, retry)
//     .addNode("query_order", nodes.queryOrder, retry)
//     .addNode("answer_new", nodes.answerNew, retry)
//     .addNode("resume_order", nodes.resumeOrder, retry)
//     .addNode("cancel", nodes.cancel, retry)
//     .addNode("handoff", nodes.handoff, retry)
//     .addNode("chat", nodes.chat, retry)
//     .addNode("clarify", nodes.clarify, retry)
//     .addNode("honest_decline", nodes.honestDecline, retry)
//     .addNode("apologize", nodes.apologize, retry)
//     .addNode("introduce_capabilities", nodes.introduceCapabilities, retry)
//     .addNode("use_tools", nodes.useTools, retry)
//     .addNode("write_confirm", nodes.writeConfirm, retry)
//     // ★ 写通道不挂 retry：重试去重由幂等键在仓库层兜底，
//     //   节点级重试会打乱"审计→执行→回执"的顺序语义
//     .addNode("execute_write", nodes.executeWrite)
//     .addEdge(START, "understand")
//     .addConditionalEdges("understand", afterUnderstand, { decide: "decide" })
//     .addConditionalEdges("decide", actionRoute, actionEdges)
//     .compile({ checkpointer: new MemorySaver() });
// }


import { StateGraph, START, END, MemorySaver } from "@langchain/langgraph";
import { CSState } from "./state";
import { createNodes } from "./node";
import { createRealBrain } from "./brain";
import { llm } from "./llm";
import { afterUnderstand, actionRoute, actionEdges } from "./routes";

/**
 * 图结构：每轮用户输入都是一次完整执行，没有 interrupt、没有节点内循环。
 * START → understand → decide → 行为节点 → END
 */
export function buildGraph(brain = createRealBrain(llm)) {
  const nodes = createNodes(brain);
  const retry = { retryPolicy: { maxAttempts: 2 } };
  return new StateGraph(CSState)
    .addNode("understand", nodes.understand, retry)
    .addNode("decide", nodes.decide)
    .addNode("ask_order", nodes.askOrder, retry)
    .addNode("help_order", nodes.helpOrder, retry)
    .addNode("query_order", nodes.queryOrder, retry)
    .addNode("answer_new", nodes.answerNew, retry)
    .addNode("resume_order", nodes.resumeOrder, retry)
    .addNode("cancel", nodes.cancel, retry)
    .addNode("handoff", nodes.handoff, retry)
    .addNode("chat", nodes.chat, retry)
    .addNode("clarify", nodes.clarify, retry)
    .addNode("honest_decline", nodes.honestDecline, retry)
    .addNode("apologize", nodes.apologize, retry)
    .addNode("introduce_capabilities", nodes.introduceCapabilities, retry)
    .addNode("use_tools", nodes.useTools, retry)
    .addNode("write_confirm", nodes.writeConfirm, retry) // 写通道不挂额外重试：幂等键在仓库层兜底
    .addNode("execute_write", nodes.executeWrite)
    .addNode("account_recovery", nodes.accountRecovery, retry) // ★
    .addNode("recommend_product", nodes.recommendProduct, retry)
    .addNode("scenario_match", nodes.scenarioMatch, retry)
    .addNode("activate_intent", nodes.activateIntent, retry)
    .addNode("reassure", nodes.reassure, retry)
    .addNode("retain", nodes.retain, retry)
    .addNode("fill_slot", nodes.fillSlot)   // 纯程序+compose，不挂 retry
    .addNode("ask_slot", nodes.askSlot)
    .addEdge(START, "understand")
    .addConditionalEdges("understand", afterUnderstand, { decide: "decide" })
    .addConditionalEdges("decide", actionRoute, actionEdges)
    .compile({ checkpointer: new MemorySaver() });
}

