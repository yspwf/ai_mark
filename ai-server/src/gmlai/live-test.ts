import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { invokeTurn } from './client1';

/** 交互式调用 gmlai；同一进程内使用同一个会话。 */
export async function runLiveTest(): Promise<void> {
  const threadId = randomUUID();
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
  });

  console.log('请输入消息，输入 exit 或 quit 退出。订单查询使用模拟数据。');
  if (process.stdin.isTTY) {
    readline.setPrompt('用户：');
    readline.prompt();
  }

  try {
    for await (const line of readline) {
      const input = line.trim();
      if (input.toLowerCase() === 'exit' || input.toLowerCase() === 'quit') break;
      if (!input) {
        if (process.stdin.isTTY) readline.prompt();
        continue;
      }

      const result = await invokeTurn(threadId, input);
      for (const reply of result.replies) console.log(`客服：${reply}`);
      for (const item of result.interrupts) console.log(`客服（等待回复）：${item.question}`);
      if (process.stdin.isTTY) readline.prompt();
    }
  } finally {
    readline.close();
  }
}
