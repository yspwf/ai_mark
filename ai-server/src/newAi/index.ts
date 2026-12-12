import { invokeTurn } from "./conversation.js";

function extractInterrupt(result: Record<string, unknown>): string | null {
  const interrupts = result.__interrupt__;
  if (!Array.isArray(interrupts) || interrupts.length === 0) return null;
  const payload = interrupts[0]?.value;
  if (payload && typeof payload === "object" && "question" in payload) {
    return String((payload as { question: unknown }).question);
  }
  return typeof payload === "string" ? payload : JSON.stringify(payload);
}

function lastAi(result: Record<string, unknown>): string | null {
  const messages = result.messages;
  if (!Array.isArray(messages)) return null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m && typeof m === "object" && "content" in m) {
      const type = typeof m.getType === "function" ? m.getType() : (m as { _getType?: () => string })._getType?.();
      if (type === "ai" && typeof m.content === "string" && m.content.trim()) {
        return m.content;
      }
    }
  }
  return null;
}

async function runScenario(label: string, threadId: string, inputs: string[]) {
  console.log(`\n===== ${label} =====`);
  const config = { configurable: { thread_id: threadId } };

  let interrupted = false;
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]!;
    console.log(`\n👤 用户: ${input}`);

    const result = (await invokeTurn(input, config, interrupted)) as Record<string, unknown>;

    const interruptQuestion = extractInterrupt(result);
    interrupted = Boolean(interruptQuestion);
    if (interruptQuestion) {
      console.log(`🤖 客服 (interrupt): ${interruptQuestion}`);
      continue;
    }

    const reply = lastAi(result);
    console.log(`🤖 客服 (${String(result.activeIntent ?? "done")}): ${reply ?? "(无文本回复)"}`);
  }
}

async function main() {
  console.log(`=== 模型: zai-org/GLM-5.3-Flash | 上下文: 内存 trimMessages 2048 token ===`);

  // 场景 1：通用咨询 → 补单号 → 查单
  await runScenario(
    "场景 1：暴雨影响快递 → 补单号 → 查单",
    "thread-001",
    ["今天天气暴雨？我的快递还能正常到达吗？", "ORD-123456"]
  );

  // 场景 2：多标签（退货政策 + 查单）
  await runScenario(
    "场景 2：多标签 退货政策 + 查单",
    "thread-002",
    ["退货政策是什么？还有帮我查一下订单 ORD-654321"]
  );

  // 场景 3：具体查单缺单号 → 澄清 → 补单号
  await runScenario(
    "场景 3：具体查单缺单号 → 补单号",
    "thread-003",
    ["我的快递到哪了", "ORD-111111"]
  );
}

main().catch(console.error);
