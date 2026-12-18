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
  const { graph } = await import("./graph-live");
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
        console.log(`\n[账本] action=${r.state.action ?? "?"} | ${fmtCounters(r.state)}`);

        // console.log(`\n客服> ${r.display}`);
        // console.log(`[账本] action=${r.state.action ?? "?"} | ${fmtCounters(r.state)}`);
    } catch (err) {
      console.error(`[出错] ${err instanceof Error ? err.message : String(err)}`);
      console.error("（如果是网络/限流问题，直接重发上一条即可，状态未写入）");
    }
  }

  rl.close();
  console.log("再见～");
}

main();
