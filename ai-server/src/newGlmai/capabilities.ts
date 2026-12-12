/** 运行期能力清单；程序和模型使用同一份声明，不代表生产系统已接入。 */
export const CAPABILITIES = {
  orderLookup: 'mock' as const,
  accountOrderCount: false,
  accountOrderList: false,
  recentPurchasedOrder: false,
  liveWeather: false,
  deliveryReschedule: false,
  courierContact: false,
  humanHandoff: false,
} as const;

export type Capabilities = typeof CAPABILITIES;
