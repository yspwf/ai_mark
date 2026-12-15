// import { MOCK_USER_ID } from "./config";

// /** 订单查询结果——四态结构化返回，回复节点只能引用这个对象里的字段 */
// export type OrderResult =
//   | { status: "found"; orderId: string; orderStatus: string; updatedAt: string }
//   | { status: "not_found"; orderId: string }
//   | { status: "forbidden"; orderId: string }
//   | { status: "error"; orderId: string };
// interface OrderRow {
//   orderId: string;
//   userId: string;
//   orderStatus: string;
//   updatedAt: string;
// }

// /** ⚠️ MOCK 数据源，尚未接入真实订单系统 */
// const MOCK_ORDERS: OrderRow[] = [
//   {
//     orderId: "ORD-123456",
//     userId: MOCK_USER_ID,
//     orderStatus: "已发货，运输中",
//     updatedAt: "2025-01-15 10:30",
//   },
//   {
//     orderId: "ORD-654321",
//     userId: "user-other-999",
//     orderStatus: "已签收",
//     updatedAt: "2025-01-10 18:00",
//   },
// ];

// export async function findOrder(
//   orderId: string,
//   userId: string = MOCK_USER_ID
// ): Promise<OrderResult> {
//   const row = MOCK_ORDERS.find((o) => o.orderId === orderId);
//   if (!row) return { status: "not_found", orderId };
//   if (row.userId !== userId) return { status: "forbidden", orderId };
//   return {
//     status: "found",
//     orderId: row.orderId,
//     orderStatus: row.orderStatus,
//     updatedAt: row.updatedAt,
//   };
// }


// export type OrderResult =
//   | { status: "found"; orderId: string; orderStatus: string; updatedAt: string }
//   | { status: "not_found" }
//   | { status: "forbidden"; reason: "not_owned" | "system_restricted" }
//   | { status: "error" };

// /** 物流查询结果——注意：失败分支和 OrderResult 一样"什么都不给" */
// export type LogisticsResult =
//   | { status: "found"; orderId: string; trace: string[]; currentLocation: string }
//   | { status: "not_found" }
//   | { status: "forbidden"; reason: "not_owned" | "system_restricted" }
//   | { status: "error" };

// const MOCK_ORDERS: Record<
//   string,
//   { owner: string; status: string; updatedAt: string; trace: string[]; currentLocation: string }
// > = {
//   "ORD-123456": {
//     owner: "me",
//     status: "运输中",
//     updatedAt: new Date().toISOString(),
//     trace: ["已下单", "已揽收", "运输中"],
//     currentLocation: "杭州转运中心",
//   },
//   "ORD-654321": {
//     owner: "someone_else",
//     status: "已签收",
//     updatedAt: new Date().toISOString(),
//     trace: ["已下单", "已揽收", "运输中", "已签收"],
//     currentLocation: "已签收",
//   },
// };

// /** ★ 唯一的归属闸：所有读接口共用。失败即拒——不存在"返回数据+附加警告"的中间态 */
// function ownershipGate(orderId: string):
//   | { ok: true; order: (typeof MOCK_ORDERS)[string] }
//   | { ok: false; result: OrderResult | LogisticsResult } {
//   const order = MOCK_ORDERS[orderId];
//   if (!order) return { ok: false, result: { status: "not_found" } };
//   if (order.owner !== "me") return { ok: false, result: { status: "forbidden", reason: "not_owned" } };
//   return { ok: true, order };
// }

// export async function findOrder(orderId: string): Promise<OrderResult> {
//   const gate = ownershipGate(orderId);
//   if (!gate.ok) return gate.result as OrderResult;
//   return {
//     status: "found",
//     orderId,
//     orderStatus: gate.order.status,
//     updatedAt: gate.order.updatedAt,
//   };
// }

// /** ★ 物流查询走同一个闸——agentLoop 读工具以后从这里取数 */
// export async function getLogistics(orderId: string): Promise<LogisticsResult> {
//   const gate = ownershipGate(orderId);
//   if (!gate.ok) return gate.result as LogisticsResult;
//   return {
//     status: "found",
//     orderId,
//     trace: gate.order.trace,
//     currentLocation: gate.order.currentLocation,
//   };
// }


/** 订单状态全集——★ 联合类型：规则和 mock 里的 typo 是编译错误而非静默失配 */
export type OrderStatus = "待付款" | "待发货" | "已发货" | "运输中" | "已签收" | "已取消";

export type OrderResult =
  | { status: "found"; orderId: string; orderStatus: OrderStatus; updatedAt: string }
  | { status: "not_found" }
  | { status: "forbidden"; reason: "not_owned" | "system_restricted" }
  | { status: "error" };

export type LogisticsResult =
  | { status: "found"; orderId: string; trace: string[]; currentLocation: string }
  | { status: "not_found" }
  | { status: "forbidden"; reason: "not_owned" | "system_restricted" }
  | { status: "error" };

const MOCK_ORDERS: Record<
  string,
  { owner: string; status: OrderStatus; updatedAt: string; trace: string[]; currentLocation: string }
> = {
  "ORD-123456": {
    owner: "me", status: "运输中", updatedAt: new Date().toISOString(),
    trace: ["已下单", "已揽收", "运输中"], currentLocation: "杭州转运中心",
  },
  "ORD-654321": {
    owner: "someone_else", status: "已签收", updatedAt: new Date().toISOString(),
    trace: ["已下单", "已揽收", "运输中", "已签收"], currentLocation: "已签收",
  },
};

/** ★ 唯一归属闸：所有读接口共用，fail closed */
function ownershipGate(orderId: string):
  | { ok: true; order: (typeof MOCK_ORDERS)[string] }
  | { ok: false; result: OrderResult | LogisticsResult } {
  const order = MOCK_ORDERS[orderId];
  if (!order) return { ok: false, result: { status: "not_found" } };
  if (order.owner !== "me") return { ok: false, result: { status: "forbidden", reason: "not_owned" } };
  return { ok: true, order };
}

export async function findOrder(orderId: string): Promise<OrderResult> {
  const gate = ownershipGate(orderId);
  if (!gate.ok) return gate.result as OrderResult;
  return { status: "found", orderId, orderStatus: gate.order.status, updatedAt: gate.order.updatedAt };
}

export async function getLogistics(orderId: string): Promise<LogisticsResult> {
  const gate = ownershipGate(orderId);
  if (!gate.ok) return gate.result as LogisticsResult;
  return { status: "found", orderId, trace: gate.order.trace, currentLocation: gate.order.currentLocation };
}


