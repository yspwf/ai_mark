import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { findOrder } from "./order-repository";

/** 只读 mock：物流详情（真实场景替换为物流 API，权限校验放网关层） */
async function getLogistics(orderId: string) {
  await findOrder(orderId); // 存在性/权限预检：无效订单先在这里暴露
  return {
    orderId,
    status: "运输中",
    currentLocation: "杭州转运中心",
    track: ["已下单", "已揽收", "运输中-杭州转运中心"],
  };
}

/** 只读 mock：退换货政策 */
async function getReturnPolicy(category?: string) {
  return {
    policy: category?.includes("生鲜")
      ? "生鲜类目签收后不支持退货。"
      : "签收 7 天内支持无理由退货，商品需保持完好。",
    note: "具体以平台审核为准。",
  };
}

const safeJson = (v: unknown) => JSON.stringify(v, null, 2);

/** 注册表里只有只读工具——写操作（退单/改地址）是 Phase 2，不在这里 */
export const ALL_READ_TOOLS = [
  tool(
    async ({ orderId }: { orderId: string }) => safeJson(await findOrder(orderId)),
    {
      name: "find_order",
      description: "根据订单号查询订单当前状态。orderId 格式：ORD- 加 6 位数字。",
      schema: z.object({ orderId: z.string() }),
    }
  ),
  tool(
    async ({ orderId }: { orderId: string }) => safeJson(await getLogistics(orderId)),
    {
      name: "get_logistics",
      description: "查询订单的物流轨迹和当前位置，需要订单号。",
      schema: z.object({ orderId: z.string() }),
    }
  ),
  tool(
    async ({ category }: { category?: string }) =>
      safeJson(await getReturnPolicy(category)),
    {
      name: "get_return_policy",
      description: "查询退换货政策。category 可选，如'生鲜'、'数码'。",
      schema: z.object({ category: z.string().optional() }),
    }
  ),
];
