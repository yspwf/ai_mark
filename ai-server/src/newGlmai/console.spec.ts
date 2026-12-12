import { Readable, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { runConsole } from './console.js';

describe('终端输入', () => {
  it('输入连续到达且服务异步时，每条非空消息都有一条结果', async () => {
    const output: string[] = [];
    const sink = new Writable({ write(chunk, _encoding, callback) { output.push(String(chunk)); callback(); } });
    const turn = vi.fn().mockImplementation(async (_session, _principal, text: string) => {
      await new Promise(resolve => setTimeout(resolve, 5));
      if (text === '失败') throw new Error('failure');
      return { reply: `回复${text}`, pendingOrder: 'none' };
    });
    await runConsole({ service: { turn }, sessionId: 's', principalId: 'demo-user',
      input: Readable.from(['第一条\n第二条\n失败\n第三条\nexit\n']), output: sink, terminal: false });
    expect(turn.mock.calls.map(call => call[2])).toEqual(['第一条', '第二条', '失败', '第三条']);
    const text = output.join('');
    expect(text.match(/客服：/g)).toHaveLength(4);
    expect(text).toContain('回复第一条');
    expect(text).toContain('本轮处理失败');
    expect(text).toContain('回复第三条');
  });

  it('交互模式输入结束后仍处理已读取的消息', async () => {
    const output: string[] = [];
    const sink = new Writable({ write(chunk, _encoding, callback) { output.push(String(chunk)); callback(); } });
    const turn = vi.fn().mockResolvedValue({ reply: '完成', pendingOrder: 'none' });
    await runConsole({ service: { turn }, sessionId: 's', principalId: 'demo-user',
      input: Readable.from(['第一条\n']), output: sink, terminal: true });
    expect(turn).toHaveBeenCalledTimes(1);
    expect(output.join('')).toContain('客服：完成');
  });
});
