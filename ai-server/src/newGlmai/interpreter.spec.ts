import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CAPABILITIES } from './capabilities.js';

const mock = vi.hoisted(() => ({ results: [] as unknown[], invoke: vi.fn() }));
vi.mock('@langchain/openai', () => ({ ChatOpenAI: class {
  withStructuredOutput() { return { invoke: mock.invoke }; }
} }));
import { LlmInterpreter } from './interpreter.js';

beforeEach(() => {
  mock.results = [];
  mock.invoke.mockReset().mockImplementation(async () => {
    if (!mock.results.length) throw new Error('no response');
    const result = mock.results.shift();
    if (result instanceof Error) throw result;
    return result;
  });
});

describe('对话理解及回复审查', () => {
  const input = { text: '无论多危险也要准时送达', pendingOrder: 'none' as const,
    history: [{ role: 'user' as const, content: '天气不好，能准时吗？' }, { role: 'assistant' as const, content: '请查看物流动态。' }], capabilities: CAPABILITIES };

  it('风险回复未通过审查时不用调侃或不实承诺', async () => {
    mock.results.push({ intent: 'general', emotion: 'urgent', risk: 'physical_safety', reply: '哈哈，您放心保证按时到！' }, { safe: false, advances: true });
    const result = await new LlmInterpreter('test').interpret(input);
    expect(result.reviewStatus).toBe('rejected');
    expect(result.reply).toContain('安全');
    expect(result.reply).not.toContain('保证按时');
    expect(mock.invoke.mock.calls[0]![0]).toEqual(expect.arrayContaining([expect.objectContaining({ content: expect.stringContaining('humanHandoff') })]));
  });

  it('审查发现重复建议时不继续重复；可行的新答复通过', async () => {
    mock.results.push({ intent: 'general', emotion: 'urgent', risk: 'normal', reply: '请查看物流动态。' }, { safe: true, advances: false });
    const rejected = await new LlmInterpreter('test').interpret(input);
    expect(rejected.reply).not.toBe('请查看物流动态。');
    expect(rejected.reviewStatus).toBe('rejected');
    mock.results.push({ intent: 'general', emotion: 'urgent', risk: 'normal', reply: '我无法确认送达时间，也无法调整配送。' }, { safe: true, advances: true });
    expect((await new LlmInterpreter('test').interpret(input)).reply).toBe('我无法确认送达时间，也无法调整配送。');
  });

  it('审查不可用时不返回未审核的模型回答', async () => {
    mock.results.push({ intent: 'general', emotion: 'neutral', risk: 'normal', reply: '订单保证明天送到' }, new Error('review unavailable'));
    const result = await new LlmInterpreter('test').interpret(input);
    expect(result.reviewStatus).toBe('unavailable');
    expect(result.reply).not.toContain('保证');
  });
});
