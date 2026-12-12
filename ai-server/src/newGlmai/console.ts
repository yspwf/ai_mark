import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { CustomerService } from './service.js';

export async function runConsole(options: {
  service: Pick<CustomerService, 'turn'>;
  sessionId: string;
  principalId: string;
  input: Readable;
  output: Writable;
  terminal: boolean;
}): Promise<void> {
  const { service, sessionId, principalId, input, output, terminal } = options;
  const rl = createInterface({ input, output, terminal });
  let closed = false;
  rl.on('close', () => { closed = true; });
  output.write('演示账号 demo-user；订单为模拟数据。输入 exit 退出。\n');
  if (terminal) { rl.setPrompt('用户：'); rl.prompt(); }
  try {
    for await (const line of rl) {
      const text = line.trim();
      if (/^(exit|quit)$/i.test(text)) break;
      if (!text) {
        if (terminal && !closed) rl.prompt();
        continue;
      }
      // 交互终端在模型调用期间暂停读取，管道输入仍交由异步迭代器缓存。
      if (terminal && !closed) rl.pause();
      try {
        const result = await service.turn(sessionId, principalId, text);
        output.write(`客服：${result.reply}\n`);
      } catch {
        output.write('客服：抱歉，本轮处理失败，请稍后重试。\n');
      } finally {
        if (terminal && !closed) rl.resume();
      }
      if (terminal && !closed) rl.prompt();
    }
  } finally { rl.close(); }
}
