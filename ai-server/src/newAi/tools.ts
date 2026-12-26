import { tool } from "@langchain/core/tools";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { findOrder, getLogistics, type OrderStatus } from "./order-repository";
import { PRODUCTS, searchProducts } from "./products";

const safeJson = (v: unknown) => JSON.stringify(v, null, 2);

// ── 商品读工具 ──
// ★ 必须定义在 ALL_READ_TOOLS 之前——const 没有 TDZ 豁免，声明顺序即正确性
export const searchProductsTool = tool(
  async ({ keyword, scenario, maxPrice }) =>
    JSON.stringify(
      searchProducts({ keyword, scenario, maxPrice }).map((p) => ({
        id: p.id,
        name: p.name,
        price: p.price,
        highlights: p.highlights,
        scenarios: p.scenarios,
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
    return p ? safeJson(p) : "商品不存在";
  },
  {
    name: "get_product",
    description: "按商品 ID 查商品详情（规格、亮点、适用场景）",
    schema: z.object({ id: z.string() }),
  }
);

// ── 读工具（可进 agentLoop）──────────────────────────
// ★ 写工具永远不进这个数组——类型上它们是裸 WriteTool，进不了 agentLoop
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
    // ★ 走归属闸，失败分支不带轨迹
    {
      name: "get_logistics",
      description: "查询订单的物流轨迹和当前位置，需要订单号。",
      schema: z.object({ orderId: z.string() }),
    }
  ),
  tool(
    async ({ category }: { category?: string }) =>
      safeJson({
        policy: category?.includes("生鲜")
          ? "生鲜类目签收后不支持退货。"
          : "签收 7 天内支持无理由退货，商品需保持完好。",
        note: "具体以平台审核为准。",
      }),
    {
      name: "get_return_policy",
      description: "查询退换货政策。category 可选（如'生鲜''数码'）；不传则返回通用政策。",
      schema: z.object({ category: z.string().optional() }),
    }
  ),
  searchProductsTool,
  getProductTool,
];

// ── 写工具 ──
export type WriteResult = {
  status: "submitted" | "rejected";
  receiptId: string;
  orderId?: string;
  detail?: string;
};
export type WriteTool = {
  name: string;
  description: string;
  schema: z.ZodObject<any>;
  run: (args: Record<string, unknown>) => Promise<WriteResult>;
};

/** 受理号生成：前缀区分业务线（RT=退货 RFD=退款 CMP=投诉 CPN=关怀券）。
 * ★ 真实接入时整段替换为服务端返回的受理号 */
const receiptId = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8).toUpperCase()}`;

/** ★ 状态资格规则（fail closed）：没配规则的工具名默认拒绝——
 * "忘配规则"表现为功能不可用（audit 可见），而不是静默放行。
 * ★ 维护纪律：新写工具上线 = 本表必须同步加规则，否则预检全拒 */
const ORDER_STATUS_RULES: Partial<Record<string, (s: OrderStatus) => boolean>> = {
  submit_return_request: (s) => s === "已发货" || s === "运输中" || s === "已签收",
  change_address: (s) => s === "待发货",
  // 已取消订单的退款已在取消流程中，不重复受理
  submit_refund_request: (s) => s !== "已取消",
  // 投诉对任何订单状态都可登记
  submit_complaint: () => true,
};

/** 返回 null = 有资格；返回字符串 = 拒绝原因 */
export function ineligibleReason(toolName: string, status: OrderStatus): string | null {
  const rule = ORDER_STATUS_RULES[toolName];
  if (!rule) return "该操作暂未开放办理";
  return rule(status) ? null : "订单当前状态无法办理该操作";
}

const returnRequestSchema = z.object({
  orderId: z.string().regex(/^ORD-\d{6}$/),
  reason: z.string().optional(),
});

const changeAddressSchema = z.object({
  orderId: z.string().regex(/^ORD-\d{6}$/),
  newAddress: z.string().min(5),
});

const refundRequestSchema = z.object({
  orderId: z.string().regex(/^ORD-\d{6}$/),
  reason: z.string(),
});

const complaintSchema = z.object({
  // 规划模型可能用 null 或空字符串表示未关联订单。非空订单号仍须校验。
  orderId: z.preprocess(
    (value) => value === null || (typeof value === "string" && !value.trim()) ? undefined : value,
    z.string().regex(/^ORD-\d{6}$/).optional()
  ),
  category: z.enum(["商品质量", "物流", "扣款争议", "服务态度", "其他"]),
  detail: z.string(),
});


/** ★ 关怀券写工具。金额是事实类内容：工具内写死，schema 不开金额参数——
 * LLM 改不了额度，就像它碰不了受理号一样 */
export const careCouponSchema = z.object({
  reason: z.string().optional(), // 仅为审计留痕，不影响发放内容
});

/** 带订单号写工具的公共前置检查：存在性/归属 + 状态资格（权威闸）。
 * 返回 WriteResult = 拒绝（最终结果，进幂等缓存）；返回 null = 通过。
 * ★ 网络类异常不在此处处理——那要 throw（不缓存，用户可重试） */
async function precheckWrite(
  toolName: string,
  orderId: string
): Promise<WriteResult | null> {
  const check = await findOrder(orderId);
  if (check.status !== "found") {
    return {
      status: "rejected",
      receiptId: "",
      orderId,
      detail: `订单不可操作（${check.status === "forbidden" ? "无权限" : "未找到"}）`,
    };
  }
  const denied = ineligibleReason(toolName, check.orderStatus);
  if (denied) return { status: "rejected", receiptId: "", orderId, detail: denied };
  return null;
}

export const ALL_WRITE_TOOLS: WriteTool[] = [
  {
    name: "issue_care_coupon",
    description:
      "给用户发放 10 元无门槛关怀券（有效期 7 天；金额与有效期由系统规则确定，不可修改）。用于流失挽留场景。",
    schema: careCouponSchema,
    run: async (raw) => {
      const { reason } = careCouponSchema.parse(raw);
      return {
        status: "submitted",
        receiptId: receiptId("CPN"),
        detail:
          "10 元无门槛关怀券，有效期 7 天" + (reason ? `（事由：${reason}）` : ""),
      };
    },
  },
  {
    name: "submit_return_request",
    description:
      "为订单提交退货申请。参数：orderId（ORD- 加 6 位数字）、reason（可选，退货原因）。",
    schema: returnRequestSchema,
    run: async (raw) => {
      const { orderId, reason } = returnRequestSchema.parse(raw);
      const denied = await precheckWrite("submit_return_request", orderId);
      if (denied) return denied;
      // 模拟提交。真实接入时：网络/超时异常直接 throw（不缓存，用户可重试）
      return {
        status: "submitted",
        receiptId: receiptId("RT"),
        orderId,
        detail: reason ? `原因：${reason}` : undefined,
      };
    },
  },
  {
    name: "change_address",
    description:
      "修改订单收货地址。参数：orderId（ORD- 加 6 位数字）、newAddress（新地址）。",
    schema: changeAddressSchema,
    run: async (raw) => {
      const { orderId, newAddress } = changeAddressSchema.parse(raw);
      const denied = await precheckWrite("change_address", orderId);
      if (denied) return denied;
      return {
        status: "submitted",
        receiptId: receiptId("RT"),
        orderId,
        detail: `新地址：${newAddress}`,
      };
    },
  },
  {
    name: "submit_refund_request",
    description:
      "为订单提交退款申请（申请后进入审核，结果以通知为准）。参数：orderId（ORD- 加 6 位数字）、reason（退款原因）。",
    schema: refundRequestSchema,
    run: async (raw) => {
      const { orderId, reason } = refundRequestSchema.parse(raw);
      const denied = await precheckWrite("submit_refund_request", orderId);
      if (denied) return denied;
      return {
        status: "submitted",
        receiptId: receiptId("RFD"),
        orderId,
        detail: `原因：${reason}`,
      };
    },
  },
  {
    name: "submit_complaint",
    description:
      "登记投诉（登记后按平台流程处理，结果以通知为准）。参数：orderId（可选，关联订单）、category（投诉分类）、detail（投诉内容）。",
    schema: complaintSchema,
    run: async (raw) => {
      const { orderId, category, detail } = complaintSchema.parse(raw);
      // ★ 无单号投诉：跳过预检直接登记；有单号则做存在性/归属检查（资格规则恒通过）
      const denied = orderId ? await precheckWrite("submit_complaint", orderId) : null;
      if (denied) return denied;
      return {
        status: "submitted",
        receiptId: receiptId("CMP"),
        ...(orderId ? { orderId } : {}), // 无单号投诉的回执不带订单号——诚实
        detail: `${category}：${detail}`,
      };
    },
  },
];
