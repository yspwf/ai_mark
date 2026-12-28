import { randomUUID } from "node:crypto";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { StateGraph, MemorySaver, END, START } from "@langchain/langgraph";
import { HumanMessage } from "@langchain/core/messages";
import { SupportState } from "./state";
import {
  understandNode, executeToolNode, finalizeNode, fallbackHandoffNode,
} from "./nodes";

function routeByUnderstand(state: typeof SupportState.State) {
  if (state.routeDecision === "complete") {
    if (state.intent === "human_handoff") return "fallbackHandoff";
    return "executeTool";
  }
  if (state.routeDecision === "handoff") return "fallbackHandoff";
  return END;
}

export const graph = new StateGraph(SupportState)
  .addNode("understand", understandNode)
  .addNode("executeTool", executeToolNode)
  .addNode("finalize", finalizeNode)
  .addNode("fallbackHandoff", fallbackHandoffNode)
  .addEdge(START, "understand")
  .addConditionalEdges("understand", routeByUnderstand, {
    executeTool: "executeTool",
    fallbackHandoff: "fallbackHandoff",
    [END]: END,
  })
  .addEdge("executeTool", "finalize")
  .addEdge("finalize", END)
  .addEdge("fallbackHandoff", END)
  .compile({ checkpointer: new MemorySaver() });

const help = `/new    开始新会话
/state  查看当前状态
/help   显示帮助
exit    退出`;

const CLIENT_TIMEOUT_MS = 130_000;

export async function runChat(input: Readable = stdin, output: Writable = stdout) {
  const rl = createInterface({ input, output });
  let threadId = randomUUID();
  let rounds = 0;
  const print = (line: string) => output.write(line + "\n");

  async function handle(text: string) {
    if (!text) return;
    if (text === "/help") return print(help);
    if (text === "/new") {
      threadId = randomUUID();
      rounds = 0;
      return print(`已切换到新会话：${threadId}`);
    }

    const configurable = { thread_id: threadId };
    if (text === "/state") {
      const { values: s } = await graph.getState({ configurable });
      print(`[状态] intent=${s.intent || "-"} | decision=${s.routeDecision ?? "-"}`);
      print(`[已收集] ${JSON.stringify(s.slots ?? {})}`);
      print(`[待补充] ${s.missingFields?.join("、") || "无"}`);
      print(`[askCount] ${s.askCount ?? 0}`);
      print(`[等待确认] ${s.awaitingConfirmation ? "是" : "否"}`);   // ← 新增
      print(`[消息数] ${s.messages?.length ?? 0}`);
      return;
    }

    let calls = 0;
    const started = performance.now();
    const path: string[] = [];

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);

    output.write("\n客服> ");
    let printedAny = false;

    try {
      const updates = await graph.stream(
        { messages: [new HumanMessage(text)], threadId },
        {
          configurable,
          streamMode: "updates" as const,
          signal: controller.signal,
          callbacks: [{ handleChatModelStart() { calls++; } }],
        }
      );

      for await (const update of updates) {
        for (const [node, delta] of Object.entries(update)) {
          path.push(node);
          if (typeof delta !== "object" || delta === null) continue;
          if (!("messages" in delta)) continue;
          for (const message of (delta as any).messages ?? []) {
            if (message.getType() === "ai") {
              print(message.text);
              printedAny = true;
            }
          }
        }
      }
    } finally {
      clearTimeout(timeoutId);
    }

    if (!printedAny) print("（无回复）");

    const { values: s } = await graph.getState({ configurable });
    const ms = Math.round(performance.now() - started);
    print(
      `[账本] round=${++rounds} | intent=${s.intent} | path=${path.join(" → ")} | ` +
      `llm=${calls} | ask=${s.askCount ?? 0} | confirm=${s.awaitingConfirmation ? "Y" : "N"} | ` +
      `missing=${s.missingFields?.join(",") || "-"} | ${ms} ms`
    );
  }

  print("=== 电商客服测试客户端（v5.0.0）===");
  print(`会话：${threadId}`);
  print(help);
  try {
    output.write("\n你> ");
    for await (const line of rl) {
      const text = line.trim();
      if (text === "exit" || text === "quit") break;
      try {
        await handle(text);
      } catch (err) {
        print(`\n[出错] ${err instanceof Error ? err.message : String(err)}`);
      }
      output.write("\n你> ");
    }
  } finally {
    rl.close();
  }
  print("再见～");
}

if (require.main === module) {
  runChat().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}


// import { randomUUID } from "node:crypto";
// import { stdin, stdout } from "node:process";
// import { createInterface } from "node:readline";
// import type { Readable, Writable } from "node:stream";
// import { StateGraph, MemorySaver, END, START } from "@langchain/langgraph";
// import { HumanMessage } from "@langchain/core/messages";
// import { SupportState } from "./state";
// import {
//   understandNode, executeToolNode, finalizeNode, fallbackHandoffNode,
// } from "./nodes";

// // ============================================================
// // 图组装：3 个分支
// //   complete → executeTool → finalize
// //   complete + human_handoff → fallbackHandoff
// //   handoff → fallbackHandoff
// //   ask / reply → END
// // ============================================================
// function routeByUnderstand(state: typeof SupportState.State) {
//   if (state.routeDecision === "complete") {
//     if (state.intent === "human_handoff") return "fallbackHandoff";
//     return "executeTool";
//   }
//   if (state.routeDecision === "handoff") return "fallbackHandoff";
//   return END;
// }

// export const graph = new StateGraph(SupportState)
//   .addNode("understand", understandNode)
//   .addNode("executeTool", executeToolNode)
//   .addNode("finalize", finalizeNode)
//   .addNode("fallbackHandoff", fallbackHandoffNode)
//   .addEdge(START, "understand")
//   .addConditionalEdges("understand", routeByUnderstand, {
//     executeTool: "executeTool",
//     fallbackHandoff: "fallbackHandoff",
//     [END]: END,
//   })
//   .addEdge("executeTool", "finalize")
//   .addEdge("finalize", END)
//   .addEdge("fallbackHandoff", END)
//   .compile({ checkpointer: new MemorySaver() });

// // ============================================================
// // 交互式客户端
// // ============================================================
// const help = `/new    开始新会话
// /state  查看当前状态
// /help   显示帮助
// exit    退出`;

// // 客户端超时：单轮最坏 = understand(45s) + finalize(45s) ≈ 90s，留余量
// const CLIENT_TIMEOUT_MS = 130_000;

// export async function runChat(input: Readable = stdin, output: Writable = stdout) {
//   const rl = createInterface({ input, output });
//   let threadId = randomUUID();
//   let rounds = 0;
//   const print = (line: string) => output.write(line + "\n");

//   async function handle(text: string) {
//     if (!text) return;
//     if (text === "/help") return print(help);
//     if (text === "/new") {
//       threadId = randomUUID();
//       rounds = 0;
//       return print(`已切换到新会话：${threadId}`);
//     }

//     const configurable = { thread_id: threadId };
//     if (text === "/state") {
//       const { values: s } = await graph.getState({ configurable });
//       print(`[状态] intent=${s.intent || "-"} | decision=${s.routeDecision ?? "-"}`);
//       print(`[已收集] ${JSON.stringify(s.slots ?? {})}`);
//       print(`[待补充] ${s.missingFields?.join("、") || "无"}`);
//       print(`[askCount] ${s.askCount ?? 0}`);
//       print(`[消息数] ${s.messages?.length ?? 0}`);
//       return;
//     }

//     let calls = 0;
//     const started = performance.now();
//     const path: string[] = [];

//     const controller = new AbortController();
//     const timeoutId = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);

//     output.write("\n客服> ");
//     let printedAny = false;

//     try {
//       const updates = await graph.stream(
//         { messages: [new HumanMessage(text)], threadId },
//         {
//           configurable,
//           streamMode: "updates" as const,
//           signal: controller.signal,
//           callbacks: [{ handleChatModelStart() { calls++; } }],
//         }
//       );

//       for await (const update of updates) {
//         for (const [node, delta] of Object.entries(update)) {
//           path.push(node);
//           if (typeof delta !== "object" || delta === null) continue;
//           if (!("messages" in delta)) continue;
//           for (const message of (delta as any).messages ?? []) {
//             if (message.getType() === "ai") {
//               print(message.text);
//               printedAny = true;
//             }
//           }
//         }
//       }
//     } finally {
//       clearTimeout(timeoutId);
//     }

//     if (!printedAny) print("（无回复）");

//     const { values: s } = await graph.getState({ configurable });
//     const ms = Math.round(performance.now() - started);
//     print(
//       `[账本] round=${++rounds} | intent=${s.intent} | path=${path.join(" → ")} | ` +
//       `llm=${calls} | ask=${s.askCount ?? 0} | missing=${s.missingFields?.join(",") || "-"} | ${ms} ms`
//     );
//   }

//   print("=== 电商客服测试客户端（合并理解版）===");
//   print(`会话：${threadId}`);
//   print(help);
//   try {
//     output.write("\n你> ");
//     for await (const line of rl) {
//       const text = line.trim();
//       if (text === "exit" || text === "quit") break;
//       try {
//         await handle(text);
//       } catch (err) {
//         print(`\n[出错] ${err instanceof Error ? err.message : String(err)}`);
//       }
//       output.write("\n你> ");
//     }
//   } finally {
//     rl.close();
//   }
//   print("再见～");
// }

// if (require.main === module) {
//   runChat().catch((err) => {
//     console.error(err);
//     process.exitCode = 1;
//   });
// }