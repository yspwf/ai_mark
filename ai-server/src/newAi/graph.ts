import { StateGraph, START, MemorySaver } from "@langchain/langgraph";
import { CSState } from "./state";
import { createNodes } from "./nodes";
import { createRealBrain } from "./brain";
import { llm } from "./llm";
import { afterUnderstand, actionRoute, actionEdges } from "./routes";

/**
 * 图结构：每轮用户输入都是一次完整执行，没有 interrupt、没有节点内循环。
 *   START → understand（LLM 理解）→ decide（程序决策+记账）→ 行为节点 → END
 * "跨轮得体"的账本保存在 state 计数器中，由 checkpointer 持久化。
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
    .addEdge(START, "understand")
    .addConditionalEdges("understand", afterUnderstand, { decide: "decide" })
    .addConditionalEdges("decide", actionRoute, actionEdges)
    .compile({ checkpointer: new MemorySaver() });
}

export const graph = buildGraph();
