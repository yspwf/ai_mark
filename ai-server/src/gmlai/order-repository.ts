/** 演示用订单查询；替换为真实接口时应在服务端校验用户身份和订单归属。 */
export interface OrderRecord {
  orderId: string;
  status: string;
  logistics: string;
  eta: string;
}

const orders: Record<string, OrderRecord> = {
  'ORD-123456': { orderId: 'ORD-123456', status: '已发货', logistics: '顺丰 SF1234567890', eta: '预计明天送达' },
  'ORD-654321': { orderId: 'ORD-654321', status: '运输中', logistics: '中通 ZT6543210000', eta: '预计后天送达' },
  'ORD-111111': { orderId: 'ORD-111111', status: '待发货', logistics: '暂无线下物流信息', eta: '暂无预计送达时间' },
};

export async function findOrder(orderId: string): Promise<OrderRecord | null> {
  const order = orders[orderId];
  return order ? { ...order } : null;
}
