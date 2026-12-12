// import { StateGraph, START, END, MemorySaver } from "@langchain/langgraph";
// import type { CompiledStateGraph } from "@langchain/langgraph";
// import { CSState } from "./state";
// import type { CSStateType } from "./state";
// import {
//   preRoute,
//   classify,
//   orderAgent,
//   awaitClarification,
//   generalAnswer,
//   generalAwaitOrder,
//   greeting,
//   nonBusiness,
//   ambiguous,
//   handoff,
//   resumeDeferred,
//   reviewReply
// } from "./nodes";
// import { intentRoute, intentEdges, deferredGateRoute, generalAnswerRoute } from "./routes";

// const builder = new StateGraph(CSState)
//   // LLM 节点配置重试策略
//   .addNode("pre_route", preRoute)
//   .addNode("classify", classify, { retryPolicy: { maxAttempts: 2 } })
//   .addNode("order_agent", orderAgent, { retryPolicy: { maxAttempts: 2 } })
//   .addNode("await_clarification", awaitClarification)
//   .addNode("general_answer", generalAnswer, { retryPolicy: { maxAttempts: 2 } })
//   .addNode("general_await_order", generalAwaitOrder)
//   .addNode("greeting", greeting, { retryPolicy: { maxAttempts: 2 } })
//   .addNode("non_business", nonBusiness, { retryPolicy: { maxAttempts: 2 } })
//   .addNode("ambiguous", ambiguous)
//   .addNode("handoff", handoff)
//   .addNode("review", reviewReply)
//   // 修复：空节点改名为 deferred_gate，避免与 resumeDeferred 函数混淆
//   .addNode("deferred_gate", () => ({}))
//   .addNode("next_intent", resumeDeferred)
//   .addEdge(START, "pre_route")
//   .addConditionalEdges(
//     "pre_route",
//     (s) => (s.activeIntent === "system_control" ? "handoff" : "classify"),
//     { handoff: "handoff", classify: "classify" }
//   )
//   .addConditionalEdges("classify", intentRoute, intentEdges)
//   .addConditionalEdges(
//     "order_agent",
//     (s) =>
//       s.activeIntent === "system_control"
//         ? "handoff"
//         : s.clarificationQuestion
//           ? "await_clarification"
//           : "deferred_gate",
//     { handoff: "handoff", await_clarification: "await_clarification", deferred_gate: "deferred_gate" }
//   )
//   .addConditionalEdges(
//     "await_clarification",
//     (s) =>
//       s.activeIntent === "system_control"
//         ? "handoff"
//         : s.clarificationQuestion
//           ? "await_clarification"
//           : s.nextStep ?? "classify",
//     {
//       handoff: "handoff",
//       await_clarification: "await_clarification",
//       classify: "classify",
//       order_agent: "order_agent",
//     }
//   )
//   // 修复：general_answer 改为条件边——只有需要订单号（缓存了回答）才去 interrupt
//   .addConditionalEdges("general_answer", generalAnswerRoute, {
//     general_await_order: "general_await_order",
//     deferred_gate: "deferred_gate",
//   })
//   .addConditionalEdges(
//     "general_await_order",
//     (s) =>
//       s.activeIntent === "system_control"
//         ? "handoff"
//         : s.orderId
//           ? "deferred_gate"
//           : s.nextStep ?? "classify",
//     {
//       handoff: "handoff",
//       deferred_gate: "deferred_gate",
//       order_agent: "order_agent",
//       classify: "classify",
//     }
//   )
//   .addEdge("greeting", "deferred_gate")
//   .addEdge("non_business", "deferred_gate")
//   .addConditionalEdges(
//     "ambiguous",
//     (s) => (s.activeIntent === "system_control" ? "handoff" : "deferred_gate"),
//     { handoff: "handoff", deferred_gate: "deferred_gate" }
//   )
//   // 修复：转人工优先于一切 deferred 意图
//   .addConditionalEdges("deferred_gate", deferredGateRoute, {
//     handoff: "handoff",
//     next: "next_intent",
//     done: "review",
//   })
//   .addConditionalEdges("next_intent", intentRoute, intentEdges)
//   .addEdge("handoff", "review")
//   .addEdge("review", END);

// type GraphDefinition = typeof CSState;

// /**
//  * 注意：MemorySaver 仅存在进程内存中——重启丢失全部会话、多实例不共享、无淘汰机制。
//  * 生产环境请换持久化 checkpointer，例如：
//  *
//  *   import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
//  *   const checkpointer = PostgresSaver.fromConnString(process.env.DATABASE_URL!);
//  *   await checkpointer.setup();
//  *   export const graph = builder.compile({ checkpointer });
//  */
// export const graph: CompiledStateGraph<
//   CSStateType,
//   typeof CSState.Update,
//   string,
//   GraphDefinition,
//   GraphDefinition
// > = builder.compile({ checkpointer: new MemorySaver() });



import { StateGraph, START, END, MemorySaver } from "@langchain/langgraph";
import type { CompiledStateGraph } from "@langchain/langgraph";
import { CSState } from "./state";
import type { CSStateType } from "./state";
import {
  preRoute,
  classify,
  orderAgent,
  awaitClarification,
  handleClarification,
  generalAnswer,
  generalAwaitOrder,
  greeting,
  nonBusiness,
  ambiguous,
  handoff,
  resumeDeferred,
  reviewReply,
} from "./nodes";
import {
  intentRoute,
  intentEdges,
  deferredGateRoute,
  generalAnswerRoute,
} from "./routes";

const builder = new StateGraph(CSState)
  .addNode("pre_route", preRoute)
  .addNode("classify", classify, { retryPolicy: { maxAttempts: 2 } })
  .addNode("order_agent", orderAgent, { retryPolicy: { maxAttempts: 2 } })
  .addNode("await_clarification", awaitClarification)
  .addNode("handle_clarification", handleClarification)
  .addNode("general_answer", generalAnswer, { retryPolicy: { maxAttempts: 2 } })
  .addNode("general_await_order", generalAwaitOrder)
  .addNode("greeting", greeting, { retryPolicy: { maxAttempts: 2 } })
  .addNode("non_business", nonBusiness, { retryPolicy: { maxAttempts: 2 } })
  .addNode("ambiguous", ambiguous)
  .addNode("handoff", handoff)
  .addNode("review", reviewReply)
  .addNode("deferred_gate", () => ({}))
  .addNode("next_intent", resumeDeferred)
  .addEdge(START, "pre_route")

  .addConditionalEdges(
    "pre_route",
    (s) => (s.activeIntent === "system_control" ? "handoff" : "classify"),
    { handoff: "handoff", classify: "classify" }
  )

  .addConditionalEdges("classify", intentRoute, intentEdges)

  .addConditionalEdges(
    "order_agent",
    (s) =>
      s.activeIntent === "system_control"
        ? "handoff"
        : s.clarificationQuestion
          ? "await_clarification"
          : "deferred_gate",
    {
      handoff: "handoff",
      await_clarification: "await_clarification",
      deferred_gate: "deferred_gate",
    }
  )

  // ★ P0-2 + P0-3 修复：
  // 1. 删除自环和 clarificationQuestion 判断——while 循环版本下，
  //    await_clarification 永远不会带着 clarificationQuestion 返回，
  //    自环是旧设计的遗留；且若 clarificationQuestion 因 undefined
  //    未被清空而残留，自环会导致重复 interrupt / 死循环。
  // 2. 每个终止分支通过 nextStep 显式声明去向，路由只看 nextStep。
  // 当前版本按轮保存输入，处理节点返回后再决定是否重新等待。
  .addEdge("await_clarification", "handle_clarification")
  .addConditionalEdges("handle_clarification", (s) => s.clarificationAction ?? 'wait', {
    wait: 'await_clarification', order_agent: 'order_agent', handoff: 'handoff', done: 'review',
  })

  .addConditionalEdges(
    "general_answer",
    generalAnswerRoute,
    {
      general_await_order: "general_await_order",
      deferred_gate: "deferred_gate",
    }
  )

  // ★ P0-2：补 review 出口（取消分支）
  .addConditionalEdges(
    "general_await_order",
    (s) =>
      s.activeIntent === "system_control"
        ? "handoff"
        : s.orderId
          ? "deferred_gate"
          : s.nextStep ?? "classify",
    {
      handoff: "handoff",
      deferred_gate: "deferred_gate",
      order_agent: "order_agent",
      classify: "classify",
      review: "review",
    }
  )

  .addEdge("greeting", "deferred_gate")
  .addEdge("non_business", "deferred_gate")

  .addConditionalEdges(
    "ambiguous",
    (s) => (s.activeIntent === "system_control" ? "handoff" : "deferred_gate"),
    { handoff: "handoff", deferred_gate: "deferred_gate" }
  )

  .addConditionalEdges("deferred_gate", deferredGateRoute, {
    handoff: "handoff",
    next: "next_intent",
    done: "review",
  })

  .addConditionalEdges("next_intent", intentRoute, intentEdges)
  .addEdge("handoff", "review")
  .addEdge("review", END);

type GraphDefinition = typeof CSState;

/**
 * 注意：MemorySaver 仅存在进程内存中——重启丢失全部会话、多实例不共享。
 * 生产环境请换持久化 checkpointer（如 PostgresSaver）。
 */
export const graph: CompiledStateGraph<
  CSStateType,
  typeof CSState.Update,
  string,
  GraphDefinition,
  GraphDefinition
> = builder.compile({ checkpointer: new MemorySaver() });
