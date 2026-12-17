// import { tool } from "@langchain/core/tools";
// import { z } from "zod";
// import { findOrder } from "./order-repository";

// /** 只读 mock：物流详情（真实场景替换为物流 API，权限校验放网关层） */
// async function getLogistics(orderId: string) {
//   await findOrder(orderId); // 存在性/权限预检：无效订单先在这里暴露
//   return {
//     orderId,
//     status: "运输中",
//     currentLocation: "杭州转运中心",
//     track: ["已下单", "已揽收", "运输中-杭州转运中心"],
//   };
// }

// /** 只读 mock：退换货政策 */
// async function getReturnPolicy(category?: string) {
//   return {
//     policy: category?.includes("生鲜")
//       ? "生鲜类目签收后不支持退货。"
//       : "签收 7 天内支持无理由退货，商品需保持完好。",
//     note: "具体以平台审核为准。",
//   };
// }

// const safeJson = (v: unknown) => JSON.stringify(v, null, 2);

// /** 注册表里只有只读工具——写操作（退单/改地址）是 Phase 2，不在这里 */
// export const ALL_READ_TOOLS = [
//   tool(
//     async ({ orderId }: { orderId: string }) => safeJson(await findOrder(orderId)),
//     {
//       name: "find_order",
//       description: "根据订单号查询订单当前状态。orderId 格式：ORD- 加 6 位数字。",
//       schema: z.object({ orderId: z.string() }),
//     }
//   ),
//   tool(
//     async ({ orderId }: { orderId: string }) => safeJson(await getLogistics(orderId)),
//     {
//       name: "get_logistics",
//       description: "查询订单的物流轨迹和当前位置，需要订单号。",
//       schema: z.object({ orderId: z.string() }),
//     }
//   ),
//   tool(
//     async ({ category }: { category?: string }) =>
//       safeJson(await getReturnPolicy(category)),
//     {
//       name: "get_return_policy",
//       description: "查询退换货政策。category 可选，如'生鲜'、'数码'。",
//       schema: z.object({ category: z.string().optional() }),
//     }
//   ),
// ];



// import { tool } from "@langchain/core/tools";
// import { randomUUID } from "node:crypto";
// import { z } from "zod";
// import { findOrder } from "./order-repository";

// // ── 读工具（可进 agentLoop）────────────────────────────

// async function getLogistics(orderId: string) {
//   await findOrder(orderId);
//   return {
//     orderId,
//     status: "运输中",
//     currentLocation: "杭州转运中心",
//     track: ["已下单", "已揽收", "运输中-杭州转运中心"],
//   };
// }

// async function getReturnPolicy(category?: string) {
//   return {
//     policy: category?.includes("生鲜")
//       ? "生鲜类目签收后不支持退货。"
//       : "签收 7 天内支持无理由退货，商品需保持完好。",
//     note: "具体以平台审核为准。",
//   };
// }

// const safeJson = (v: unknown) => JSON.stringify(v, null, 2);

// export const ALL_READ_TOOLS = [
//   tool(
//     async ({ orderId }: { orderId: string }) => safeJson(await findOrder(orderId)),
//     {
//       name: "find_order",
//       description: "根据订单号查询订单当前状态。orderId 格式：ORD- 加 6 位数字。",
//       schema: z.object({ orderId: z.string() }),
//     }
//   ),
//   tool(
//     async ({ orderId }: { orderId: string }) => safeJson(await getLogistics(orderId)),
//     {
//       name: "get_logistics",
//       description: "查询订单的物流轨迹和当前位置，需要订单号。",
//       schema: z.object({ orderId: z.string() }),
//     }
//   ),
//   tool(
//     async ({ category }: { category?: string }) =>
//       safeJson(await getReturnPolicy(category)),
//     {
//       name: "get_return_policy",
//       description: "查询退换货政策。category 可选，如'生鲜'、'数码'。",
//       schema: z.object({ category: z.string().optional() }),
//     }
//   ),
// ];

// // ── 写工具（★ 类型上就不是 StructuredTool，进不了 bindTools/agentLoop；
// //      只能由 execute_write 节点在用户确认后、程序侧执行）──────────

// export type WriteResult = {
//   status: "submitted" | "rejected";
//   receiptId: string;
//   orderId?: string;
//   detail?: string;
// };

// export type WriteTool = {
//   name: string;
//   description: string; // 给 planWrite 的 LLM 看
//   schema: z.ZodObject<any>; // 程序侧参数校验：确认前 parse 一次，执行时 run 内部再 parse 一次
//   run: (args: Record<string, unknown>) => Promise<WriteResult>;
// };

// const mockReceiptId = () => `RT-${randomUUID().slice(0, 8).toUpperCase()}`;

// const returnRequestSchema = z.object({
//   orderId: z.string().regex(/^ORD-\d{6}$/),
//   reason: z.string().optional(),
// });

// const changeAddressSchema = z.object({
//   orderId: z.string().regex(/^ORD-\d{6}$/),
//   newAddress: z.string().min(5),
// });

// export const ALL_WRITE_TOOLS: WriteTool[] = [
//   {
//     name: "submit_return_request",
//     description:
//       "为订单提交退货申请。参数：orderId（ORD- 加 6 位数字）、reason（可选，退货原因）。",
//     schema: returnRequestSchema,
//     run: async (raw) => {
//       const { orderId, reason } = returnRequestSchema.parse(raw);
//       // ★ 执行前权限/存在性校验在程序侧——不依赖 LLM 选对订单
//       const check = await findOrder(orderId);
//       if (check.status !== "found") {
//         return {
//           status: "rejected",
//           receiptId: "",
//           orderId,
//           detail: `订单不可操作（${check.status === "forbidden" ? "无权限" : "未找到"}）`,
//         };
//       }
//       // 模拟提交；真实场景这里是售后系统 API（幂等键由仓库层传给它）
//       return {
//         status: "submitted",
//         receiptId: mockReceiptId(),
//         orderId,
//         detail: reason ? `原因：${reason}` : undefined,
//       };
//     },
//   },
//   {
//     name: "change_address",
//     description:
//       "修改订单收货地址。参数：orderId（ORD- 加 6 位数字）、newAddress（新地址）。",
//     schema: changeAddressSchema,
//     run: async (raw) => {
//       const { orderId, newAddress } = changeAddressSchema.parse(raw);
//       const check = await findOrder(orderId);
//       if (check.status !== "found") {
//         return {
//           status: "rejected",
//           receiptId: "",
//           orderId,
//           detail: `订单不可操作（${check.status === "forbidden" ? "无权限" : "未找到"}）`,
//         };
//       }
//       return {
//         status: "submitted",
//         receiptId: mockReceiptId(),
//         orderId,
//         detail: `新地址：${newAddress}`,
//       };
//     },
//   },
// ];




import { tool } from "@langchain/core/tools";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { findOrder, getLogistics, type OrderStatus } from "./order-repository";
import { PRODUCTS, searchProducts } from "./products";

// ── 读工具（可进 agentLoop）──────────────────────────
const safeJson = (v: unknown) => JSON.stringify(v, null, 2);

export const ALL_READ_TOOLS = [
  tool(
    async ({ orderId }: { orderId: string }) => safeJson(await findOrder(orderId)),
    { name: "find_order", description: "根据订单号查询订单当前状态。orderId 格式：ORD- 加 6 位数字。", schema: z.object({ orderId: z.string() }) }
  ),
  tool(
    async ({ orderId }: { orderId: string }) => safeJson(await getLogistics(orderId)), // ★ 走归属闸，失败分支不带轨迹
    { name: "get_logistics", description: "查询订单的物流轨迹和当前位置，需要订单号。", schema: z.object({ orderId: z.string() }) }
  ),
  tool(
    async ({ category }: { category?: string }) =>
      safeJson({
        policy: category?.includes("生鲜") ? "生鲜类目签收后不支持退货。" : "签收 7 天内支持无理由退货，商品需保持完好。",
        note: "具体以平台审核为准。",
      }),
    { name: "get_return_policy", description: "查询退换货政策。category 可选（如'生鲜''数码'）；不传则返回通用政策。", schema: z.object({ category: z.string().optional() }) }
  ),
];

// ── 写工具（★ 类型上不是 StructuredTool，进不了 agentLoop）──
export type WriteResult = { status: "submitted" | "rejected"; receiptId: string; orderId?: string; detail?: string };
export type WriteTool = {
  name: string;
  description: string;
  schema: z.ZodObject<any>;
  run: (args: Record<string, unknown>) => Promise<WriteResult>;
};

/** ★ 状态资格规则（P0-6 fail closed）：没配规则的工具名默认拒绝——
 *  "忘配规则"表现为功能不可用（audit 可见），而不是静默放行 */
const ORDER_STATUS_RULES: Partial<Record<string, (s: OrderStatus) => boolean>> = {
  submit_return_request: (s) => s === "已发货" || s === "运输中" || s === "已签收",
  change_address: (s) => s === "待发货",
};

/** 返回 null = 有资格；返回字符串 = 拒绝原因 */
export function ineligibleReason(toolName: string, status: OrderStatus): string | null {
  const rule = ORDER_STATUS_RULES[toolName];
  if (!rule) return "该操作暂未开放办理";
  return rule(status) ? null : "订单当前状态无法办理该操作";
}

const mockReceiptId = () => `RT-${randomUUID().slice(0, 8).toUpperCase()}`;
const returnRequestSchema = z.object({
  orderId: z.string().regex(/^ORD-\d{6}$/),
  reason: z.string().optional(),
});
const changeAddressSchema = z.object({
  orderId: z.string().regex(/^ORD-\d{6}$/),
  newAddress: z.string().min(5),
});

export const ALL_WRITE_TOOLS: WriteTool[] = [
  {
    name: "submit_return_request",
    description: "为订单提交退货申请。参数：orderId（ORD- 加 6 位数字）、reason（可选，退货原因）。",
    schema: returnRequestSchema,
    run: async (raw) => {
      const { orderId, reason } = returnRequestSchema.parse(raw);
      const check = await findOrder(orderId);
      if (check.status !== "found") {
        // ★ 归属/存在性拒绝 = 最终结果：return（进幂等缓存），不 throw（P0-7）
        return { status: "rejected", receiptId: "", orderId, detail: `订单不可操作（${check.status === "forbidden" ? "无权限" : "未找到"}）` };
      }
      // ★ 资格闸（权威检查）：只在 found 分支后、消费已取回的 orderStatus（P0-5 顺序红线）
      const denied = ineligibleReason("submit_return_request", check.orderStatus);
      if (denied) return { status: "rejected", receiptId: "", orderId, detail: denied };
      // 模拟提交。★ 真实接入时：网络/超时异常直接 throw（不缓存，用户可重试）——与拒绝的 return 语义严格区分
      return { status: "submitted", receiptId: mockReceiptId(), orderId, detail: reason ? `原因：${reason}` : undefined };
    },
  },
  {
    name: "change_address",
    description: "修改订单收货地址。参数：orderId（ORD- 加 6 位数字）、newAddress（新地址）。",
    schema: changeAddressSchema,
    run: async (raw) => {
      const { orderId, newAddress } = changeAddressSchema.parse(raw);
      const check = await findOrder(orderId);
      if (check.status !== "found") {
        return { status: "rejected", receiptId: "", orderId, detail: `订单不可操作（${check.status === "forbidden" ? "无权限" : "未找到"}）` };
      }
      const denied = ineligibleReason("change_address", check.orderStatus);
      if (denied) return { status: "rejected", receiptId: "", orderId, detail: denied };
      return { status: "submitted", receiptId: mockReceiptId(), orderId, detail: `新地址：${newAddress}` };
    },
  },
];




/** 产品检索读工具——推荐前必调（understand 走专设节点时由程序直调 searchProducts，此工具供 agentLoop 自助查询用） */
export const searchProductsTool = tool(
  async ({ keyword, scenario, maxPrice }) =>
    JSON.stringify(
      searchProducts({ keyword, scenario, maxPrice }).map((p) => ({
        id: p.id, name: p.name, price: p.price, highlights: p.highlights, scenarios: p.scenarios,
      }))
    ),
  {
    name: "search_products",
    description: "按关键词、场景标签或价格上限检索商品。推荐商品前必须调用。",
    schema: z.object({
      keyword: z.string().optional(),
      scenario: z.string().optional(),
      maxPrice: z.number().optional(),
    }),
  }
);

export const getProductTool = tool(
  async ({ id }) => {
    const p = PRODUCTS.find((x) => x.id === id);
    return p ? JSON.stringify(p) : "商品不存在";
  },
  {
    name: "get_product",
    description: "按商品 ID 查商品详情（规格、亮点、适用场景）",
    schema: z.object({ id: z.string() }),
  }
);
// ALL_READ_TOOLS 数组里追加这两个
