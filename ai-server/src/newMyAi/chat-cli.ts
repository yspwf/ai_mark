// import { randomUUID } from "node:crypto";
// import { stdin, stdout } from "node:process";
// import { createInterface } from "node:readline";
// import type { Readable, Writable } from "node:stream";
// import { HumanMessage } from "@langchain/core/messages";
// import { graph } from "./support-agent";

// const help = `/new    开始新会话，清空本轮账本
// /state  查看当前意图、已收集信息和待补字段
// /help   显示帮助
// exit    退出（也可输入 quit）`;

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
//       return print(`已切换到新会话：${threadId}（账本清零）`);
//     }

//     const configurable = { thread_id: threadId };
//     if (text === "/state") {
//       const { values: s } = await graph.getState({ configurable });
//       print(`[状态] intent=${s.intent || "-"} | next=${s.nextNode ?? "-"} | decision=${s.routeDecision ?? "-"}`);
//       print(`[已收集] ${JSON.stringify(s.slots ?? {})}`);
//       print(`[待补充] ${s.missingFields?.join("、") || "无"}`);
//       print(`[消息数] ${s.messages?.length ?? 0}`);
//       return;
//     }

//     let calls = 0;
//     const started = performance.now();
//     const path: string[] = [];
//     output.write("\n客服> ");
//     const config = {
//       configurable,
//       streamMode: "updates" as const,
//       callbacks: [{ handleChatModelStart() { calls++; } }],
//     };
//     let last = started;
//     const timings: string[] = [];
//     try {
//       const updates = await graph.stream({ messages: [new HumanMessage(text)] }, config);
//       for await (const update of updates) {
//         for (const [node, delta] of Object.entries(update)) {
//           path.push(node);
//           const now = performance.now();
//           timings.push(`${node}=${Math.round(now - last)}ms`);
//           last = now;
//           if (!("messages" in delta)) continue;
//           // 只显示写入会话的回复，避免打印工具原始结果和模型结构化参数。
//           for (const message of delta.messages ?? []) {
//             if (message.getType() === "ai") print(message.text);
//           }
//         }
//       }
//     } catch (err) {
//       const { next } = await graph.getState({ configurable });
//       const stage = next[0] ?? "graph";
//       const ms = Math.round(performance.now() - last);
//       const timeout = err instanceof Error && /timeout|timed out|abort/i.test(err.name + " " + err.message);
//       const reason = timeout ? "请求超时" : err instanceof Error ? err.message : String(err);
//       print(`\n[出错] ${stage} 耗时 ${ms} ms | llm=${calls} | ${reason}`);
//       return;
//     }
//     const { values: s } = await graph.getState({ configurable });
//     const ms = Math.round(performance.now() - started);
//     print(`[账本] round=${++rounds} | intent=${s.intent} | path=${path.join(" → ")} | llm=${calls} | missing=${s.missingFields.join(",") || "-"} | ${ms} ms`);
//     print(`[节点耗时] ${timings.join(" | ")}`);
//   }

//   print("=== 电商客服测试客户端（模拟订单和工单） ===");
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

import { randomUUID } from "node:crypto";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { HumanMessage } from "@langchain/core/messages";
import { graph } from "./support-agent";
import { CONFIG } from "./nodes";

const help = `/new 开始新会话，清空本轮账本
/state 查看当前意图、已收集信息和待补字段
/help 显示帮助
exit 退出（也可输入 quit）`;

function isAbort(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === "AbortError" ||
    err.name === "TimeoutError" ||
    /abort|timed? ?out/i.test(err.message ?? "")
  );
}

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
      return print(`已切换到新会话：${threadId}（账本清零）`);
    }
    const configurable = { thread_id: threadId };
    if (text === "/state") {
      const { values: s } = await graph.getState({ configurable });
      print(`[状态] intent=${s.intent || "-"} | next=${s.nextNode ?? "-"} | decision=${s.routeDecision ?? "-"}`);
      print(`[已收集] ${JSON.stringify(s.slots ?? {})}`);
      print(`[待补充] ${s.missingFields?.join("、") || "无"}`);
      print(`[消息数] ${s.messages?.length ?? 0}`);
      return;
    }
    let calls = 0;
    const started = performance.now();
    const path: string[] = [];
    output.write("\n客服> ");

    // ★ 整轮预算：超时主动中断，不让用户无限等待
    const ctrl = new AbortController();
    const budget = setTimeout(() => ctrl.abort(), CONFIG.turnBudgetMs);

    try {
      const config = {
        configurable,
        streamMode: "updates" as const,
        signal: ctrl.signal, // ★ 传给 LangGraph，超预算中断整轮
        callbacks: [{ handleChatModelStart() { calls++; } }],
      };
      const updates = await graph.stream(
        { messages: [new HumanMessage(text)] },
        config
      );
      for await (const update of updates) {
        for (const [node, delta] of Object.entries(update)) {
          path.push(node);
          if (!("messages" in delta)) continue;
          for (const message of (delta as any).messages ?? []) {
            if (message.getType() === "ai") print(message.text);
          }
        }
      }
    } finally {
      clearTimeout(budget);
    }

    let ms = Math.round(performance.now() - started);
    try {
      const { values: s } = await graph.getState({ configurable });
      print(
        `[账本] round=${++rounds} | intent=${s.intent} | path=${path.join(" → ")} | llm=${calls} | ask=${s.askCount} | missing=${s.missingFields.join(",") || "-"} | ${ms} ms`
      );
    } catch {
      print(`[账本] round=${++rounds} | path=${path.join(" → ")} | llm=${calls} | ${ms} ms`);
    }
  }

  print("=== 电商客服测试客户端（模拟订单和工单） ===");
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
        if (isAbort(err)) {
          print("\n[超时] 本轮处理超时，已中断。您可以直接重试，或说「转人工」由人工处理。");
        } else {
          print(`\n[出错] ${err instanceof Error ? err.message : String(err)}`);
        }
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
