import type { Order, OrderRepository, OrderResult } from './types.js';

// 测试数据及其归属；真实系统必须用可信的认证身份和持久化数据替换。
const orders: Record<string, { owner: string; order: Order }> = {
  'ORD-123456': { owner: 'demo-user', order: { id: 'ORD-123456', status: '已发货', logistics: '顺丰 SF1234567890', eta: '预计明天送达' } },
  'ORD-654321': { owner: 'another-user', order: { id: 'ORD-654321', status: '运输中', logistics: '中通 ZT6543210000', eta: '预计后天送达' } },
};

export class MockOrderRepository implements OrderRepository {
  async find(principalId: string, orderId: string): Promise<OrderResult> {
    const entry = orders[orderId];
    if (!entry) return { kind: 'not_found' };
    if (entry.owner !== principalId) return { kind: 'forbidden' };
    return { kind: 'found', order: { ...entry.order }, source: 'mock' };
  }
}
