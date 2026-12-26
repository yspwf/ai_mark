import { AIMessage, HumanMessage } from "@langchain/core/messages";
import { expect, it, vi } from "vitest";
import { createRealBrain, type BrainDeps, type WritePlan } from "./brain";
import { buildGraph } from "./graph";

async function runComplaint(plans: WritePlan[]) {
  const compose = vi.fn().mockRejectedValue(new Error("Request timed out."));
  const brain: BrainDeps = {
    understand: async () => ({ intents: ["write_request"], summary: "投诉" }),
    planWrite: async () => plans,
    compose,
    findOrder: vi.fn(),
    agentLoop: vi.fn(),
  };
  const result = await buildGraph(brain).invoke(
    { messages: [
      new HumanMessage("ORD-123456 的快递到哪了？"),
      new AIMessage("订单 ORD-123456 运输中。"),
      new HumanMessage("订单被扣了两笔，我要投诉"),
    ] },
    { configurable: { thread_id: "complaint-confirm" } }
  );
  expect(compose).not.toHaveBeenCalled();
  expect(result.writeReceipt).toBeNull();
  return result;
}

const complaint = { toolName: "submit_complaint", summary: "投诉重复扣款" };
const args = { category: "扣款争议", detail: "重复扣款" };

it.each([undefined, "", null, "  "])("accepts an omitted complaint order ID (%j)", async (orderId) => {
  const result = await runComplaint([{ ...complaint, args: { ...args, orderId } }]);
  expect(result.awaiting).toBe("write_confirm");
  expect(result.pendingWrite).toMatchObject({ toolName: "submit_complaint", args });
  expect(result.pendingWrite?.args.orderId).toBeUndefined();
  expect(result.messages.at(-1)?.content).toContain("未关联订单");
  expect(result.messages.at(-1)?.content).toContain("扣款争议，重复扣款。回复“确认”后提交投诉，回复“取消”则放弃");
});

it.each([
  [undefined, "你怎么知道是那笔订单被扣了两次？"],
  ["ORD-123456", "刚才登记的跟 ORD-654321 有什么关系？"],
] as const)("uses model intent and receipt after a topic change (%s)", async (orderId, question) => {
  const understand = vi.fn().mockResolvedValue({ intents: ["receipt_question"], summary: "追问投诉依据" });
  const compose = vi.fn().mockResolvedValue({ content: "模型根据登记信息生成的答复" });
  const brain = createRealBrain({
    withStructuredOutput: () => ({ invoke: understand }),
    invoke: compose,
  } as unknown as Parameters<typeof createRealBrain>[0]);
  const graph = buildGraph(brain);
  const receipt = {
    toolName: "submit_complaint", status: "submitted", receiptId: "CMP-56857A19",
    finishedAt: "2026-12-26T03:39:00Z", orderId,
  };
  const result = await graph.invoke({
    writeReceipt: receipt,
    rememberedSlots: { orderId: "ORD-654321" },
    messages: [
      new HumanMessage("今天天气好吗"),
      new AIMessage("我无法查询天气。"),
      new HumanMessage(question),
    ],
  }, { configurable: { thread_id: "complaint-follow-up" } });
  expect(understand).toHaveBeenCalledTimes(1);
  expect(compose).toHaveBeenCalledTimes(1);
  for (const call of [understand, compose]) {
    const messages = call.mock.calls[0][0];
    expect(messages.at(-1).content).toBe(question);
    expect(JSON.stringify(messages)).toContain(receipt.receiptId);
  }
  expect(result.dispatchSource).toBe("llm");
  expect(result.writeReceipt).toEqual(receipt);
  expect(result.messages.at(-1)?.content).toBe("模型根据登记信息生成的答复");
});

it.each([
  [{ ...args, orderId: "ORD-12" }, "orderId"],
  [{ category: "扣款争议" }, "detail"],
  [{ ...args, category: "无效分类" }, "category"],
] as const)("asks for missing or invalid complaint data (%j)", async (fields, key) => {
  const result = await runComplaint([{ ...complaint, args: fields }]);
  expect(result.awaiting).toBe("slot");
  expect(result.writeIntent?.missing).toEqual([key]);
  expect(result.pendingWrite).toBeNull();
});

it("clarifies an empty plan without asking for an order ID", async () => {
  const result = await runComplaint([]);
  expect(result.action).toBe("clarify");
  expect(result.awaiting).toBeNull();
  expect(result.pendingWrite).toBeNull();
});
