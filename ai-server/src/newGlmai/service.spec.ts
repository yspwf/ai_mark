import { describe, expect, it, vi } from 'vitest';
import { CustomerService } from './service.js';
import { MockOrderRepository } from './orders.js';
import type { Decision, Interpreter, OrderRepository } from './types.js';

function setup(decisions: Decision[], orders: OrderRepository = new MockOrderRepository()) {
  const interpret = vi.fn<Interpreter['interpret']>().mockImplementation(async () => {
    const result = decisions.shift();
    if (!result) throw new Error('unexpected model call');
    return result;
  });
  return { service: new CustomerService({ interpret }, orders), interpret };
}
const d = (intent: Decision['intent'], reply = ''): Decision => ({ intent, reply });

describe('客服闭环', () => {
  it('缺单号后查询，只返回实际 mock 数据，不采用模型编造的订单回复', async () => {
    const { service } = setup([d('order_lookup'), d('provide_order_id', '已送达且免费赔偿')]);
    expect((await service.turn('s', 'demo-user', '查订单')).pendingOrder).toBe('awaiting_order_id');
    const result = await service.turn('s', 'demo-user', 'ORD-123456');
    expect(result.reply).toContain('【模拟查询】');
    expect(result.reply).toContain('已发货');
    expect(result.reply).not.toContain('已送达');
    expect(result.orderResult?.kind).toBe('found');
    expect(result.pendingOrder).toBe('none');
  });

  it('查单期间换话题、寻求帮助，再提供单号时继续原查询', async () => {
    const { service, interpret } = setup([d('order_lookup'), d('change_topic', '我无法查询实时天气，建议查看天气 App。'), d('order_help'), d('provide_order_id')]);
    await service.turn('s', 'demo-user', '查订单');
    const weather = await service.turn('s', 'demo-user', '天气怎么样');
    expect(weather.reply).toContain('天气');
    expect(weather.pendingOrder).toBe('paused');
    const help = await service.turn('s', 'demo-user', '订单号丢了');
    expect(help.reply).toContain('我的订单');
    expect(help.pendingOrder).toBe('awaiting_order_id');
    expect((await service.turn('s', 'demo-user', 'ORD-123456')).reply).toContain('ORD-123456');
    expect(interpret.mock.calls[2]![0].pendingOrder).toBe('paused');
  });

  it('取消查询后不会因旧单号或旧状态继续查询', async () => {
    const find = vi.fn< OrderRepository['find']>();
    const { service } = setup([d('order_lookup'), d('cancel'), d('general', '您好')], { find });
    await service.turn('s', 'demo-user', '查订单');
    expect((await service.turn('s', 'demo-user', '不查了')).pendingOrder).toBe('none');
    expect((await service.turn('s', 'demo-user', '你好')).reply).toBe('您好');
    expect(find).not.toHaveBeenCalled();
  });

  it('人工请求只说明渠道，没有声称已转接', async () => {
    const { service } = setup([d('order_lookup'), d('handoff')]);
    await service.turn('s', 'demo-user', '查订单');
    const result = await service.turn('s', 'demo-user', '转人工');
    expect(result.pendingOrder).toBe('none');
    expect(result.reply).toContain('尚未接入');
    expect(result.reply).not.toContain('正在转接');
  });

  it('区分不存在、无权限和服务失败，不使用模型捏造的事实', async () => {
    const repository: OrderRepository = { find: vi.fn().mockRejectedValueOnce(new Error('offline')) };
    const failed = setup([d('order_lookup', '已经送达')], repository);
    const failure = await failed.service.turn('s', 'demo-user', '查 ORD-123456');
    expect(failure.orderResult?.kind).toBe('unavailable');
    expect(failure.reply).not.toContain('送达');
    const mock = setup([d('order_lookup'), d('order_lookup')]);
    expect((await mock.service.turn('a', 'demo-user', '查 ORD-999999')).orderResult?.kind).toBe('not_found');
    expect((await mock.service.turn('b', 'demo-user', '查 ORD-654321')).orderResult?.kind).toBe('forbidden');
  });

  it('隔离会话与账号，并发时同一会话按顺序处理', async () => {
    const { service, interpret } = setup([d('order_lookup'), d('provide_order_id'), d('general', '你好')]);
    const first = service.turn('s', 'demo-user', '查订单');
    const second = service.turn('s', 'demo-user', 'ORD-123456');
    expect((await first).pendingOrder).toBe('awaiting_order_id');
    expect((await second).orderResult?.kind).toBe('found');
    expect(interpret.mock.calls[1]![0].pendingOrder).toBe('awaiting_order_id');
    await expect(service.turn('s', 'another-user', '你好')).rejects.toThrow('无权访问');
    expect((await service.turn('other', 'another-user', '你好')).pendingOrder).toBe('none');
  });

  it('模型失败不执行订单查询、不清除待查询状态', async () => {
    const find = vi.fn<OrderRepository['find']>();
    const { service } = setup([d('order_lookup')], { find });
    await service.turn('s', 'demo-user', '查订单');
    const result = await service.turn('s', 'demo-user', 'ORD-123456');
    expect(result.pendingOrder).toBe('awaiting_order_id');
    expect(result.reply).toContain('稍后重试');
    expect(find).not.toHaveBeenCalled();
  });

  it('连续四次无法理解才建议联系人工，保留待查询订单且不重复触发', async () => {
    const { service } = setup([d('order_lookup'), ...Array.from({ length: 5 }, () => d('unclear', '请再说明一下')), d('provide_order_id')]);
    await service.turn('s', 'demo-user', '查订单');
    for (let i = 0; i < 3; i++) {
      const result = await service.turn('s', 'demo-user', `无意义输入${i}`);
      expect(result.suggestedHandoff).toBeUndefined();
      expect(result.pendingOrder).toBe('awaiting_order_id');
    }
    const fourth = await service.turn('s', 'demo-user', '第四次无法理解');
    expect(fourth.suggestedHandoff).toBe(true);
    expect(fourth.reply).toContain('人工客服渠道');
    expect(fourth.reply).not.toContain('正在转接');
    expect(fourth.pendingOrder).toBe('awaiting_order_id');
    expect((await service.turn('s', 'demo-user', '第五次无法理解')).suggestedHandoff).toBeUndefined();
    expect((await service.turn('s', 'demo-user', 'ORD-123456')).orderResult?.kind).toBe('found');
  });

  it('识别出明确意图后重置计数，会话之间计数互不影响', async () => {
    const { service } = setup([d('unclear'), d('unclear'), d('general', '您好'), d('unclear'), d('unclear'), d('unclear'), d('unclear'), d('unclear')]);
    await service.turn('a', 'demo-user', 'a1');
    await service.turn('a', 'demo-user', 'a2');
    await service.turn('a', 'demo-user', '你好');
    expect((await service.turn('b', 'demo-user', 'b1')).suggestedHandoff).toBeUndefined();
    for (let i = 0; i < 3; i++) expect((await service.turn('a', 'demo-user', `a${i + 3}`)).suggestedHandoff).toBeUndefined();
    expect((await service.turn('a', 'demo-user', 'a6')).suggestedHandoff).toBe(true);
  });

  it('模型调用失败不算无法理解，且无订单时不声称保留订单', async () => {
    const decisions = [d('unclear'), d('unclear'), d('unclear'), d('unclear')];
    const interpret = vi.fn<Interpreter['interpret']>().mockRejectedValueOnce(new Error('offline')).mockImplementation(async () => decisions.shift()!);
    const service = new CustomerService({ interpret }, new MockOrderRepository());
    expect((await service.turn('s', 'demo-user', '网络异常')).suggestedHandoff).toBeUndefined();
    for (let i = 0; i < 3; i++) expect((await service.turn('s', 'demo-user', `消息${i}`)).suggestedHandoff).toBeUndefined();
    const fourth = await service.turn('s', 'demo-user', '消息3');
    expect(fourth.suggestedHandoff).toBe(true);
    expect(fourth.reply).not.toContain('订单查询');
  });

  it.each(['56546156165', '42', '0000123'])('孤立数字 %s 即使被模型误判也不创建订单任务', async (text) => {
    const find = vi.fn<OrderRepository['find']>();
    const { service } = setup([d('order_lookup', '请提供订单号')], { find });
    const result = await service.turn('s', 'demo-user', text);
    expect(result.pendingOrder).toBe('none');
    expect(result.reply).toContain('希望我帮您做什么');
    expect(find).not.toHaveBeenCalled();
  });

  it.each(['order_count', 'order_list', 'recent_order'] as const)('不将 %s 当成单笔查询', async (intent) => {
    const find = vi.fn<OrderRepository['find']>();
    const { service } = setup([d(intent, '请提供订单号')], { find });
    const result = await service.turn('s', 'demo-user', '查看我的订单');
    expect(result.pendingOrder).toBe('none');
    expect(result.reply).toContain('无法');
    expect(result.reply).not.toContain('请提供订单号');
    expect(find).not.toHaveBeenCalled();
  });

  it('最近购买和本次对话查询区分，缓存结果只属于当前会话', async () => {
    const { service } = setup([d('last_queried_order'), d('order_lookup'), d('last_queried_order'), d('recent_order'), d('last_queried_order')]);
    expect((await service.turn('a', 'demo-user', '之前查询的订单是什么')).reply).toContain('还没有成功查询');
    await service.turn('a', 'demo-user', '查询 ORD-123456');
    const last = await service.turn('a', 'demo-user', '刚查过的订单是什么');
    expect(last.reply).toContain('ORD-123456');
    expect(last.reply).toContain('当时');
    expect((await service.turn('a', 'demo-user', '上个订单是什么')).reply).toContain('还是账号最近购买');
    expect((await service.turn('b', 'demo-user', '刚才查询的订单')).reply).toContain('还没有成功查询');
  });

  it('连续重复的未识别回复不会每次输出相同文字，人工提示仅出现一次', async () => {
    const { service } = setup(Array.from({ length: 6 }, () => d('unclear', '没有看明白')));
    const replies: string[] = [];
    for (let i = 0; i < 6; i++) replies.push((await service.turn('s', 'demo-user', `输入${i}`)).reply);
    for (let i = 1; i < replies.length; i++) expect(replies[i]).not.toBe(replies[i - 1]);
    expect(replies.filter(reply => reply.includes('人工客服渠道'))).toHaveLength(1);
    expect(replies.join('')).not.toContain('订单号');
  });

  it('话题切换与不满回应不会触发订单仓库，待处理任务仍保留', async () => {
    const find = vi.fn<OrderRepository['find']>();
    const { service } = setup([d('order_lookup'), d('general', '250'), d('general', '抱歉没有帮到您。')], { find });
    await service.turn('s', 'demo-user', '查询订单');
    expect((await service.turn('s', 'demo-user', '计算 10 * 20 + 50')).reply).toBe('250');
    const complaint = await service.turn('s', 'demo-user', '什么都不会');
    expect(complaint.reply).toContain('抱歉');
    expect(complaint.pendingOrder).toBe('paused');
    expect(find).not.toHaveBeenCalled();
  });

  it('诊断记录分类、计数重置、人工提示及审查结果，不记录用户原文', async () => {
    const decisions: Decision[] = [d('unclear'), d('unclear'), d('general', '您好'), d('unclear'), d('unclear'), d('unclear'), d('unclear')];
    const events: import('./types.js').TurnDiagnostic[] = [];
    const service = new CustomerService({ interpret: async () => decisions.shift()! }, new MockOrderRepository(), event => events.push(event));
    for (let i = 0; i < 7; i++) await service.turn('s', 'demo-user', `敏感文本${i}`);
    expect(events.map(e => e.consecutiveUnclear)).toEqual([1, 2, 0, 1, 2, 3, 4]);
    expect(events.map(e => e.intent)).toEqual(['unclear', 'unclear', 'general', 'unclear', 'unclear', 'unclear', 'unclear']);
    expect(JSON.stringify(events)).not.toContain('敏感文本');
    expect(events.every(e => e.outcome === 'completed' && e.turnId)).toBe(true);
  });
});
