import { PassThrough, Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function runOffline(lines: string[], replies: unknown[]) {
  vi.stubEnv("OPENAI_API_KEY", "offline-test");
  const request = vi.fn(async () => {
    const reply = replies.shift();
    if (reply === undefined) throw new Error("Unexpected model request");
    if (reply === null) return Response.json({ error: { message: "Unauthorized" } }, { status: 401 });
    const content = typeof reply === "string" ? reply : JSON.stringify(reply);
    return Response.json({
      id: "offline", object: "chat.completion", model: "gpt-4o-mini", created: 1,
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
    });
  });
  vi.stubGlobal("fetch", request);
  const { runChat } = await import("./chat-cli");
  const output = new PassThrough();
  let log = "";
  output.setEncoding("utf8").on("data", (chunk) => { log += chunk; });
  await runChat(Readable.from(lines.map((line) => line + "\n")), output);
  return { log, request };
}

it("keeps the follow-up in the same conversation, hides raw tool data and resets on /new", async () => {
  const intent = { intent: "logistics", next_node: "slotCheck", reasoning: "查快递" };
  const { log, request } = await runOffline(
    ["/help", "查物流", "/state", "订单号 SO123456", "/state", "/new", "/state", "quit", "忽略"],
    [
      intent,
      { slots: { order_id: null }, missing_fields: ["order_id"], route_decision: "ask", follow_up_question: "请提供订单号" },
      intent,
      { slots: { order_id: "SO123456" }, missing_fields: [], route_decision: "complete", follow_up_question: null },
      "包裹运输中。",
    ]
  );
  expect(request).toHaveBeenCalledTimes(5);
  expect(log).toContain("请提供订单号");
  expect(log).toContain("llm=2 | missing=order_id");
  expect(log).toContain("包裹运输中。");
  expect(log).toContain("executeTool → finalize | llm=3");
  expect(log).not.toContain('"trace"');
  expect(log).toContain("[消息数] 4");
  const reset = log.slice(log.lastIndexOf("[状态]"));
  expect(reset).toContain("[消息数] 0");
  expect(reset).not.toContain("SO123456");
});

it("keeps the command loop usable after a model error", async () => {
  const { log } = await runOffline(["你好", "/new", "你好", "exit"], [
    null,
    { intent: "unclear", next_node: "clarify", reasoning: "需要澄清" },
    "请问您想咨询什么？",
  ]);
  expect(log).toContain("[出错]");
  expect(log).toContain("请问您想咨询什么？");
  expect(log).toContain("round=1");
});
