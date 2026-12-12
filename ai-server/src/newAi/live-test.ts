import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { invokeTurn } from './conversation.js';

/** 交互式调用模型，使用同一个 thread 进行多轮对话。 */
export async function runLiveTest() {
  const config = { configurable: { thread_id: randomUUID() } };
  // const inputs = ['今天天气暴雨？我的快递还能正常到达吗?', '我的快递到哪了？', 'ORD-123456'];
  // const inputs = ['帮我处理下这个', '帮我弄一下那个东西'];
  // const inputs = ['今天天气怎么样？', '我现在不在家，可以更改送货时间吗？'];
  let interrupted = false;
  let seenMessages = 0;
  let previousQuestion: string | undefined;

  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
  });
  console.log('请输入消息，输入 exit 或 quit 退出。');
  if (process.stdin.isTTY) readline.setPrompt('用户：');
  if (process.stdin.isTTY) readline.prompt();

  try {
    for await (const line of readline) {
      const input = line.trim();
      if (input.toLowerCase() === 'exit' || input.toLowerCase() === 'quit')
        break;
      if (!input) {
        if (process.stdin.isTTY) readline.prompt();
        continue;
      }
      const result = await invokeTurn(input, config, interrupted);
      const messages = result.messages ?? [];
      for (const message of messages.slice(seenMessages)) {
        if (message.getType() === 'ai' && typeof message.content === 'string') {
          if (interrupted && message.content === previousQuestion) continue;
          console.log(`客服：${message.content}`);
        }
      }
      seenMessages = messages.length;

      const interrupts = (
        result as typeof result & { __interrupt__?: { value: unknown }[] }
      ).__interrupt__;
      interrupted = Boolean(interrupts?.length);
      if (interrupted) {
        const payload = interrupts![0]!.value;
        const question =
          payload && typeof payload === 'object' && 'question' in payload
            ? String(payload.question)
            : JSON.stringify(payload);
        previousQuestion = question;
        console.log(`客服（等待回复）：${question}`);
      }
      if (process.stdin.isTTY) readline.prompt();
    }
  } finally {
    readline.close();
  }
}
