import readline from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { HumanMessage } from "@langchain/core/messages";
import type { CSStateType } from "./state";
// import type { MemorySaver } from "@langchain/langgraph";
// import { invokeTurn } from './client';

function printHelp() {
  console.log(`
命令：
  /new     开一个新会话（thread_id 重新计数，账本清零）
  /state   打印当前完整状态（含全部计数器）
  /help    显示本帮助
  exit     退出
其他任何输入都会作为用户消息发给客服系统。
`);
}

// function fmtCounters(s: CSStateType): string {
//   return [
//     `awaiting=${s.awaiting ?? "null"}`,
//     `paused=${s.queryPaused}`,
//     `askRounds=${s.askRounds}`,
//     `clarify=${s.clarifyRounds}`,
//     `offTopic=${s.offTopicCount}`,
//     `frustrated=${s.frustratedCount}`,
//     `decline=${s.declineCount}`,
//   ].join(" | ");
// }


function fmtCounters(s: CSStateType): string {
  return [
    `awaiting=${s.awaiting ?? "null"}`, `paused=${s.queryPaused}`,
    `askRounds=${s.askRounds}`, `clarify=${s.clarifyRounds}`,
    `offTopic=${s.offTopicCount}`, `frustrated=${s.frustratedCount}`,
    `decline=${s.declineCount}`,
  ].join(" | ");
}


async function main() {
//   if (!process.env.GLM_API_KEY) {
//     console.error("缺少环境变量 GLM_API_KEY。请先：export GLM_API_KEY=你的key");
//     process.exit(1);
//   }

  // 动态导入：llm.ts 在模块加载时就校验 key，放在 key 检查之后更友好
  const { buildGraph } = await import("./graph");
  const { createRealBrain } = await import("./brain");
  const { llm } = await import("./llm");
  const brain = createRealBrain(llm);

  // SDK 的异步队列可能截断调用栈，在 CLI 边界补上失败阶段。
  async function traceCall<T>(stage: string, call: () => Promise<T>): Promise<T> {
    const start = performance.now();
    try {
      return await call();
    } catch (err) {
      console.error(`\n[${stage}] 调用失败，耗时 ${Math.round(performance.now() - start)} ms`);
      throw err;
    }
  }

  const graph = buildGraph({
    ...brain,
    planWrite: (...args) => traceCall("planWrite", () => brain.planWrite(...args)),
    compose: (...args) => traceCall("compose", () => brain.compose(...args)),
  });
  const { invokeTurn, invokeTurnStream  } = await import("./client");
  const g = graph as unknown as {
    invoke: (input: { messages: HumanMessage[] }, config: object) => Promise<unknown>;
    getState: (config: object) => Promise<{ values: CSStateType }>;
  };

  const rl = readline.createInterface({ input: stdin, output: stdout });
  let threadN = 0;
  let threadId = `cli-${++threadN}`;

  console.log(`=== 跨轮得体测试客户端 ===`);
  console.log(`会话：${threadId}`);
  printHelp();

  for (;;) {
    const line = await rl.question("\n你> ").catch(() => "exit");
    const input = line.trim();

    if (input === "" ) continue;
    if (input === "exit" || input === "quit") break;
    if (input === "/help") { printHelp(); continue; }

    const config = { configurable: { thread_id: threadId } };

    if (input === "/new") {
      threadId = `cli-${++threadN}`;
      console.log(`已切换到新会话：${threadId}（账本清零）`);
      continue;
    }

    // if (input === "/state") {
    //   const s = (await graph.getState({ configurable: { thread_id: threadId } })).values;
    //   console.log(`[状态] action=${s.action ?? "null"} | ${fmtCounters(s)}`);
    //   console.log(`[消息数] ${s.messages.length}`);
    //   continue;
    // }

    if (input === "/state") {
      const s = (await graph.getState({ configurable: { thread_id: threadId } })).values;
      console.log(`[状态] action=${s.action ?? "null"} | ${fmtCounters(s)}`);
      // ★ 新增：确认门 + 回执
      if (s.pendingWrite) {
        console.log(`[待确认] ${s.pendingWrite.summary}（${s.pendingWrite.toolName}，id=${s.pendingWrite.id.slice(0, 8)}）`);
      }
      if (s.writeReceipt) {
        console.log(`[回执] ${s.writeReceipt.receiptId} | ${s.writeReceipt.toolName} | ${s.writeReceipt.status}${s.writeReceipt.deduped ? " | 命中幂等" : ""}`);
      }
      console.log(`[消息数] ${s.messages.length}`);
      continue;
    }


    try {
    //   const before = (await g.getState(config)).values;
    //   const msgCount = before.messages?.length ?? 0;

    //   await g.invoke({ messages: [new HumanMessage(input)] }, config);

    //   const after = (await g.getState(config)).values;
    //   const newAi = after.messages.slice(msgCount).filter((m) => m.getType() === "ai");
    //   const reply = String(newAi.at(-1)?.content ?? "(无回复)");

    //   console.log(`\n客服> ${reply}`);
    //   console.log(`[账本] action=${after.action ?? "?"} | ${fmtCounters(after)}`);

        // const r = await invokeTurn(threadId, input, graph as never);



        // ★ 旧写法（非流式）：
        // const r = await invokeTurn(threadId, input, graph as never);
        // console.log(`\n客服> ${r.display}`);

        // ★ 新写法（流式）：消息按节点产出顺序逐条到达
        process.stdout.write("\n客服> ");
        const r = await invokeTurnStream(threadId, input, graph as never, (text) => {
          process.stdout.write(text);
        });
        // 注意：内容已经在上面边收边打了，这里不要再打 r.display（会重复一遍）
        console.log(`[账本] action=${r.state.action ?? "?"} | src=${r.src ?? "?"} | llm=${r.llmCalls} | ${fmtCounters(r.state)}`);

        // console.log(`\n客服> ${r.display}`);
        // console.log(`[账本] action=${r.state.action ?? "?"} | ${fmtCounters(r.state)}`);
    } catch (err) {
      console.error("\n[出错]", err instanceof Error ? err.stack ?? err.message : String(err));
    }
  }

  rl.close();
  console.log("再见～");
}

main();
