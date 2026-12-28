// src/support-agent.ts
import { StateGraph, MemorySaver, START, END } from "@langchain/langgraph";
import { HumanMessage, AIMessage } from "@langchain/core/messages";
import { randomUUID } from "node:crypto";
import readline from "node:readline";
import { SupportState, PROMPT_VERSION, TOOL_INTENTS } from "./state";
import { understandNode, executeToolNode, finalizeNode, fallbackHandoffNode, clearIdempotencyCache } from "./nodes";
import { logger } from "./logger";

const CLIENT_TIMEOUT_MS = 75_000;

function routeByUnderstand(state: typeof SupportState.State): "executeTool" | "fallbackHandoff" | typeof END {
  if (state.routeDecision === "complete") {
    return TOOL_INTENTS.includes(state.intent) ? "executeTool" : "fallbackHandoff";
  }
  if (state.routeDecision === "handoff") return "fallbackHandoff";
  return END;
}

export const graph = new StateGraph(SupportState)
  .addNode("understand", understandNode)
  .addNode("executeTool", executeToolNode)
  .addNode("finalize", finalizeNode)
  .addNode("fallbackHandoff", fallbackHandoffNode)
  .addEdge(START, "understand")
  .addConditionalEdges("understand", routeByUnderstand, {
    executeTool: "executeTool", fallbackHandoff: "fallbackHandoff", [END]: END,
  })
  .addEdge("executeTool", "finalize")
  .addEdge("finalize", END)
  .addEdge("fallbackHandoff", END)
  .compile({ checkpointer: new MemorySaver() });

let ledgerEnabled = true;
logger.on((entry) => {
  if (!ledgerEnabled) return;
  const mark = entry.level === "warn" ? "⚠" : entry.level === "error" ? "✖" : "·";
  console.log(`客服> [${mark}] ${entry.event} ${JSON.stringify(entry.meta ?? {})}`);
});

const current = { threadId: randomUUID() };

async function runTurn(text: string) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
  const started = Date.now();
  try {
    const s = await graph.invoke(
      { messages: [new HumanMessage(text)], threadId: current.threadId },
      { configurable: { thread_id: current.threadId }, signal: controller.signal }
    );
    const last = [...s.messages].reverse().find((m) => m instanceof AIMessage);
    console.log(`客服< ${last?.content?.toString().trim() ?? "（无回复）"}`);
    console.log(`       (${Date.now() - started} ms)`);
  } catch (e: any) {
    if (e?.name === "AbortError") console.log("客服< 本轮处理超时了。如已办理请勿重复提交，可以说「转人工」由专员处理。");
    else console.log(`客服< [出错] ${String(e).slice(0, 120)}`);
  } finally { clearTimeout(timer); }
}

async function printState() {
  const snap = await graph.getState({ configurable: { thread_id: current.threadId } });
  const s = snap.values as typeof SupportState.State;
  console.log("── /state ──");
  console.log(`意图: ${s.intent}  决策: ${s.routeDecision}  等待确认: ${s.awaitingConfirmation}  追问: ${s.askCount}`);
  console.log(`待补字段: ${s.missingFields.join(", ") || "（无）"}`);
  console.log(`已转人工案件: ${JSON.stringify(s.handedOffCases)}`);
  console.log("意图桶:", JSON.stringify(s.slotsByIntent));
  console.log("工具结果:", JSON.stringify(s.toolResultByIntent));
  console.log("──────────");
}

async function main() {
  console.log(`[prompt ${PROMPT_VERSION}] 电商客服已就绪。命令：/state · /new 新会话 · /reset-idem 清幂等表 · /ledger 开关日志 · /exit 退出`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.setPrompt("你> ");
  rl.prompt();
  rl.on("line", async (line) => {
    const text = line.trim();
    if (!text) return rl.prompt();
    if (text === "/exit") return rl.close();
    if (text === "/state") { await printState(); return rl.prompt(); }
    if (text === "/new") { current.threadId = randomUUID(); console.log("客服< 已开启新会话。"); return rl.prompt(); }
    if (text === "/reset-idem") { clearIdempotencyCache(); return rl.prompt(); }
    if (text === "/ledger") { ledgerEnabled = !ledgerEnabled; console.log(`账本日志: ${ledgerEnabled ? "开" : "关"}`); return rl.prompt(); }
    await runTurn(text);
    rl.prompt();
  }).on("close", () => process.exit(0));
}

main();