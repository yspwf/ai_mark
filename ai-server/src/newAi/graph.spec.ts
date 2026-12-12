import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AIMessage, HumanMessage } from '@langchain/core/messages';
import { Command } from '@langchain/langgraph';

const mocks = vi.hoisted(() => ({ tools: [] as unknown[], answers: [] as unknown[], toolInvoke: vi.fn(), invoke: vi.fn() }));
vi.mock('./llm.js', () => ({ llm: {
  bindTools: () => ({ invoke: mocks.toolInvoke }),
  invoke: mocks.invoke,
} }));
vi.mock('./context.js', () => ({ getTrimmedHistory: async (messages: unknown[]) => messages }));

import { graph } from './graph.js';
import { invokeTurn } from './conversation.js';
import * as orders from './order-repository.js';

const classify = (...intents: string[]) => ({ tool_calls: [{ name: 'classify_intent', args: { intents: intents.map(intent => ({ intent, confidence: 0.99, reason: 'test' })) } }] });
const clarify = () => ({ tool_calls: [{ name: 'ask_clarification', args: { question: '请提供订单号', missingFields: ['orderId'] } }] });
const order = (orderId = 'ORD-123456') => ({ tool_calls: [{ name: 'query_order', args: { orderId, ambiguity: '', confidence: 0.99 } }] });
const config = () => ({ configurable: { thread_id: crypto.randomUUID() } });
const replies = (result: { messages: unknown[] }) => result.messages.filter((m): m is AIMessage => m instanceof AIMessage).map(m => m.content);
const interrupts = (result: unknown) => (result as { __interrupt__?: { value: unknown }[] }).__interrupt__;

beforeEach(() => {
  vi.restoreAllMocks();
  mocks.tools = [];
  mocks.answers = [];
  mocks.toolInvoke.mockReset().mockImplementation(async () => {
    if (!mocks.tools.length) throw new Error('Unexpected tool invocation');
    return mocks.tools.shift();
  });
  mocks.invoke.mockReset().mockImplementation(async () => {
    if (!mocks.answers.length) throw new Error('Unexpected model invocation');
    return new AIMessage(String(mocks.answers.shift()));
  });
});

describe('customer service graph', () => {
  it('answers a single greeting', async () => {
    mocks.tools.push(classify('greeting'));
    mocks.answers.push('你好');
    const result = await graph.invoke({ messages: [new HumanMessage('你好')] }, config());
    expect(replies(result)).toEqual(['你好']);
  });

  it('returns the matching mock order rather than the same data for every ID', async () => {
    mocks.tools.push(classify('business_specific'), order('ORD-654321'));
    const result = await invokeTurn('查询 ORD-654321', config(), false);
    expect(result.orderData).toMatchObject({ orderId: 'ORD-654321', status: '运输中' });
    expect(replies(result)).toEqual([expect.stringContaining('【模拟查询】订单 ORD-654321')]);
  });

  it('reports an unknown order without retaining a previous order result', async () => {
    mocks.tools.push(classify('business_specific'), order(), classify('business_specific'), order('ORD-999999'));
    const thread = config();
    await invokeTurn('查询 ORD-123456', thread, false);
    const result = await invokeTurn('查询 ORD-999999', thread, false);
    expect(result.orderData).toBeUndefined();
    expect(result.orderId).toBeUndefined();
    expect(replies(result).at(-1)).toContain('未找到订单 ORD-999999');
  });

  it('reports a query failure without fabricating a result', async () => {
    vi.spyOn(orders, 'findOrder').mockRejectedValueOnce(new Error('offline'));
    mocks.tools.push(classify('business_specific'), order());
    const result = await invokeTurn('查询 ORD-123456', config(), false);
    expect(result.orderData).toBeUndefined();
    expect(replies(result)).toEqual(['【模拟查询】订单查询暂时不可用，请稍后重试。']);
  });

  it('asks for clarification when a model invents an order ID', async () => {
    mocks.tools.push(classify('business_specific'), order(), clarify());
    const result = await invokeTurn('查我的订单', config(), false);
    expect(result.orderData).toBeUndefined();
    expect(interrupts(result)?.[0]?.value).toMatchObject({ question: '请提供订单号' });
  });

  it('handles all deferred intents sequentially after the primary intent', async () => {
    mocks.tools.push(classify('business_specific', 'business_general', 'greeting'), order());
    mocks.answers.push('政策说明', '您好');
    const result = await graph.invoke({ messages: [new HumanMessage('查 ORD-123456 和退货政策') ] }, config());
    expect(replies(result)).toEqual([expect.stringContaining('ORD-123456'), '政策说明', '您好']);
  });

  it('resumes a missing order without repeating the pre-interrupt model call', async () => {
    mocks.tools.push(classify('business_specific'), clarify(), order());
    const thread = config();
    const first = await graph.invoke({ messages: [new HumanMessage('我的订单呢')] }, thread);
    expect(interrupts(first)?.[0]?.value).toMatchObject({ question: '请提供订单号' });
    expect(mocks.toolInvoke).toHaveBeenCalledTimes(2);
    const result = await graph.invoke(new Command({ resume: 'ORD-123456' }), thread);
    expect(replies(result)).toContainEqual(expect.stringContaining('ORD-123456'));
    expect(mocks.toolInvoke).toHaveBeenCalledTimes(3);
  });

  it('continues deferred intents after order clarification resumes', async () => {
    mocks.tools.push(classify('business_specific', 'business_general'), clarify(), order());
    mocks.answers.push('政策说明');
    const thread = config();
    await invokeTurn('查询订单和退货政策', thread, false);
    const result = await invokeTurn('ORD-123456', thread, true);
    expect(replies(result)).toEqual(['请提供订单号', expect.stringContaining('ORD-123456'), '政策说明']);
  });

  it('accepts a new message after a completed turn', async () => {
    mocks.tools.push(classify('greeting'), classify('greeting'));
    mocks.answers.push('你好', '再见');
    const thread = config();
    await invokeTurn('你好', thread, false);
    const result = await invokeTurn('再见', thread, false);
    expect(replies(result)).toEqual(['你好', '再见']);
  });

  it('hands off after repeated invalid clarification answers', async () => {
    mocks.tools.push(classify('business_specific'), clarify());
    const thread = config();
    await graph.invoke({ messages: [new HumanMessage('查订单')] }, thread);
    const second = await graph.invoke(new Command({ resume: '不知道' }), thread);
    expect(interrupts(second)).toHaveLength(1);
    const result = await graph.invoke(new Command({ resume: '还是不知道' }), thread);
    expect(result.handoffReason).toBe('clarify_loop_exceeded');
    expect(replies(result)).toContain('好的，正在为您转接人工客服，请稍候～');
    expect(mocks.toolInvoke).toHaveBeenCalledTimes(2);
  });
});
