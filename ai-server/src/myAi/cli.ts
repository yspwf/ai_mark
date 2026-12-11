import readline from "readline";
import { DEMO_ORDERS, runAgent } from "./strongPickIntent";

async function main() {
  
  // 2. 建立 readline 通道
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const ask = () =>
    new Promise<string>((resolve) => rl.question("> ", resolve));

  // 3. 会话状态
  let threadId: string | undefined;
  let userId = "u1";
  let pendingResume = false; // 上一轮是否停在 interrupt

  console.log("=".repeat(64));
  console.log(" 电商客服 Agent CLI（本地演示订单数据）");
  console.log(" 特殊命令：/new 新会话  /user <id> 模拟切换用户  /exit 退出");
  console.log("-".repeat(64));
  console.log(" 预置订单：");
  for (const order of DEMO_ORDERS) {
    console.log(`   ${order.orderId} | 用户 ${order.userId} | ${order.status}`);
  }

  console.log(` 当前用户：${userId}`);
  console.log("=".repeat(64));

  // 4. 主循环
  while (true) {
    const input = await ask();
    if (!input.trim() && !pendingResume) continue;

    if (input === "/exit") {
      console.log("再见 👋");
      break;
    }
    if (input === "/new") {
      threadId = undefined;
      pendingResume = false;
      console.log("[新会话已开启]");
      continue;
    }
    if (input.startsWith("/user ")) {
      const nextUserId = input.slice(6).trim();
      if (!nextUserId) {
        console.log("用法：/user <id>");
        continue;
      }
      userId = nextUserId;
      threadId = undefined;
      pendingResume = false;
      console.log(`[当前用户：${userId}，会话已重置]`);
      continue;
    }

    try {
      const result = await runAgent(input, {
        threadId,
        resume: pendingResume,
        userId,
      });
      threadId = result.threadId;
      pendingResume = !result.done;
      console.log(result.done ? `🤖 ${result.reply}` : `❓ ${result.reply}`);
    } catch (e) {
      console.error("❌ 调用失败：", e);
      if (pendingResume) {
        console.log("[当前交互仍在等待回复；请重试刚才的输入，或使用 /new 放弃该会话]");
      }
    }
  }

  rl.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
