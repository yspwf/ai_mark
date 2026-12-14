import { MOCK_USER_ID } from "./config";

/** 订单查询结果——四态结构化返回，回复节点只能引用这个对象里的字段 */
export type OrderResult =
  | { status: "found"; orderId: string; orderStatus: string; updatedAt: string }
  | { status: "not_found"; orderId: string }
  | { status: "forbidden"; orderId: string }
  | { status: "error"; orderId: string };

interface OrderRow {
  orderId: string;
  userId: string;
  orderStatus: string;
  updatedAt: string;
}

/** ⚠️ MOCK 数据源，尚未接入真实订单系统 */
const MOCK_ORDERS: OrderRow[] = [
  {
    orderId: "ORD-123456",
    userId: MOCK_USER_ID,
    orderStatus: "已发货，运输中",
    updatedAt: "2025-01-15 10:30",
  },
  {
    orderId: "ORD-654321",
    userId: "user-other-999",
    orderStatus: "已签收",
    updatedAt: "2025-01-10 18:00",
  },
];

export async function findOrder(
  orderId: string,
  userId: string = MOCK_USER_ID
): Promise<OrderResult> {
  const row = MOCK_ORDERS.find((o) => o.orderId === orderId);
  if (!row) return { status: "not_found", orderId };
  if (row.userId !== userId) return { status: "forbidden", orderId };
  return {
    status: "found",
    orderId: row.orderId,
    orderStatus: row.orderStatus,
    updatedAt: row.updatedAt,
  };
}
