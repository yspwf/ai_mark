import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ calls: [] as unknown[], invoke: vi.fn(), classifyResume: vi.fn() }));
vi.mock('./llm', () => ({ llm: { bindTools: () => ({ invoke: mocks.invoke }), invoke: vi.fn() } }));
vi.mock('./context', () => ({ getTrimmedHistory: async (messages: unknown[]) => messages }));
vi.mock('./resume-classifier', () => ({ classifyResume: mocks.classifyResume }));

import { invokeTurn } from './client1';

const classify = { tool_calls: [{ name: 'classify_intent', args: { intents: [{ intent: 'business_specific', confidence: 0.99, reason: '查询订单' }] } }] };
const question = { tool_calls: [{ name: 'ask_clarification', args: { question: '请提供订单号，我帮您查询。', missingFields: ['orderId'] } }] };
const order = { tool_calls: [{ name: 'query_order', args: { orderId: 'ORD-123456', ambiguity: '', confidence: 0.99 } }] };
const thread = () => crypto.randomUUID();

beforeEach(() => {
  mocks.calls = [];
  mocks.invoke.mockReset().mockImplementation(async () => {
    if (!mocks.calls.length) throw new Error('unexpected model call');
    return mocks.calls.shift();
  });
  mocks.classifyResume.mockReset().mockResolvedValue(null);
});

describe('订单澄清入口', () => {
  it('逐轮回答天气与订单号求助，查询时不重复已展示的问题', async () => {
    mocks.calls.push(classify, question, order);
    const id = thread();
    const first = await invokeTurn(id, '帮我查订单');
    expect(first.interrupts[0]?.question).toBe('请提供订单号，我帮您查询。');
    const weather = await invokeTurn(id, '今天天气怎么样？');
    expect(weather.replies).toEqual([]);
    expect(weather.interrupts[0]?.question).toContain('天气 App');
    const help = await invokeTurn(id, '我找不到订单号。');
    expect(help.replies).toEqual([]);
    expect(help.interrupts[0]?.question).toContain('我的订单');
    expect(help.interrupts[0]?.question).toContain('人工客服');
    const found = await invokeTurn(id, 'ORD-123456');
    expect(found.interrupts).toEqual([]);
    expect(found.replies).toEqual([expect.stringContaining('【模拟查询】订单 ORD-123456')]);
    expect(mocks.classifyResume).not.toHaveBeenCalled();
  });

  it('只在询问人工后把“需要”理解为确认', async () => {
    mocks.calls.push(classify, question);
    const id = thread();
    await invokeTurn(id, '查订单');
    await invokeTurn(id, '我找不到订单号');
    const result = await invokeTurn(id, '需要');
    expect(result.interrupts).toEqual([]);
    expect(result.replies).toHaveLength(1);
    expect(result.replies[0]).toContain('人工客服');
  });

  it('拒绝人工后仍能继续提供订单号', async () => {
    mocks.calls.push(classify, question, order);
    const id = thread();
    await invokeTurn(id, '查订单');
    await invokeTurn(id, '我找不到订单号');
    const no = await invokeTurn(id, '不需要');
    expect(no.interrupts[0]?.question).toContain('暂不联系人工');
    const found = await invokeTurn(id, 'ORD-123456');
    expect(found.replies).toEqual([expect.stringContaining('ORD-123456')]);
  });

  it('澄清中“还是不知道”结合上下文提示如何查找订单号', async () => {
    mocks.calls.push(classify, question);
    const id = thread();
    await invokeTurn(id, '查订单');
    await invokeTurn(id, '今天天气怎么样');
    const result = await invokeTurn(id, '还是不知道');
    expect(result.interrupts[0]?.question).toContain('我的订单');
    expect(mocks.classifyResume).not.toHaveBeenCalled();
  });

  it('取消后结束澄清', async () => {
    mocks.calls.push(classify, question);
    const id = thread();
    await invokeTurn(id, '查订单');
    const result = await invokeTurn(id, '取消查询');
    expect(result.interrupts).toEqual([]);
    expect(result.replies).toEqual([expect.stringContaining('先不查询')]);
  });

  it('明确不需要人工时继续等待，而非转接', async () => {
    mocks.calls.push(classify, question);
    const id = thread();
    await invokeTurn(id, '查订单');
    const result = await invokeTurn(id, '不用人工');
    expect(result.interrupts[0]?.question).toContain('暂不联系人工');
    expect(result.replies).toEqual([]);
    expect(mocks.classifyResume).not.toHaveBeenCalled();
  });

  it('连续无法理解时结束查询而不声称已转接', async () => {
    mocks.calls.push(classify, question);
    const id = thread();
    await invokeTurn(id, '查订单');
    await invokeTurn(id, '???');
    await invokeTurn(id, '???');
    const result = await invokeTurn(id, '???');
    expect(result.interrupts).toEqual([]);
    expect(result.replies).toEqual([expect.stringContaining('暂停这次查询')]);
    expect(result.replies[0]).not.toContain('正在为您转接');
  });

  it('已处理的模型分类不会在下一轮恢复时重放', async () => {
    mocks.calls.push(classify, question, order);
    mocks.classifyResume.mockResolvedValueOnce({ intent: 'off_topic', orderId: null, ack: null });
    const id = thread();
    await invokeTurn(id, '查订单');
    await invokeTurn(id, '帮我讲个故事');
    expect(mocks.classifyResume).toHaveBeenCalledTimes(1);
    await invokeTurn(id, 'ORD-123456');
    expect(mocks.classifyResume).toHaveBeenCalledTimes(1);
  });
});
