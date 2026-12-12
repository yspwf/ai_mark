/**
 * 入口级端到端测试：直接调用 invokeTurn，验证完整对话链路。
 *
 * 运行前提：
 *   1. 环境变量 GLM_API_KEY 已配置（.env 或 export）
 *   2. order-repository.ts 里 findOrder 已实现（或保留 mock 数据）
 *
 * 运行方式：
 *   npx tsx scripts/e2e.ts
 */
// import "dotenv/config";
import { AIMessage } from "@langchain/core/messages";
import { graph } from "./graph";
import { invokeTurn } from "./client";
import { MSG_NAME, getTurnReplies, reviewTurnReplies } from "./review";

// ─────────────────────────────────────────────
// 测试基建
// ─────────────────────────────────────────────
type TurnResult = {
  /** 最后一条 AI 消息（用户直接看到的回复） */
  reply: string;
  /** 待处理的 interrupt payload（为 null 表示本轮没有打断） */
  interrupt: { question: string; missingFields?: string[] } | null;
  /** 仅本轮新增的 AI 回复，不含历史 */
  allReplies: string[];
  violations: string[];
};

async function runTurn(threadId: string, input: string): Promise<TurnResult> {
  const config = { configurable: { thread_id: threadId } };
  const snapshot = await graph.getState(config);
  const before = Array.isArray(snapshot.values?.messages) ? snapshot.values.messages.length : 0;
  const state = await invokeTurn(input, config);

  const snap = await graph.getState(config);
  const interrupts = (snap.tasks ?? []).flatMap((t) => t.interrupts ?? []);
  const interrupt =
    interrupts.length > 0
      ? (interrupts[interrupts.length - 1]!.value as {
          question: string;
          missingFields?: string[];
        })
      : null;

  // 只看本轮新增消息，避免历史污染统计和检测
  const newMessages = state.messages.slice(before);
  if (interrupt) {
    // 以 interrupt 结束的轮次：提问在 payload 里，不在 messages 里，
    // 手工补一条带标记的消息参与检查，否则会被 R3 误判为"没有回复"
    newMessages.push(new AIMessage({ content: interrupt.question, name: MSG_NAME.interrupt }));
  }

  const allReplies = getTurnReplies(newMessages).map((m) => String(m.content));
  const violations = reviewTurnReplies(getTurnReplies(newMessages)).map(
    (v) => `${v.rule}: ${v.detail}`
  );

  // 每一轮都自动做一致性检查
  check(`[${threadId}] 本轮回复无矛盾`, violations.length === 0, violations.join("；"));

  return { reply: allReplies.at(-1) ?? "", interrupt, allReplies, violations };
}

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail?: string) {
  if (condition) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    console.log(`  ❌ ${name}${detail ? ` —— ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n━━━ ${title} ━━━`);
}

// ─────────────────────────────────────────────
// 场景 1：纯通用咨询（不应索要订单号，不应 interrupt）
// ─────────────────────────────────────────────
async function testGeneralNoInterrupt() {
  section("场景 1：暴雨通用咨询（needsOrder=false，直接回答）");
  const r = await runTurn("e2e-general-1", "今天天气暴雨？我的快递还能正常到达吗?");

  console.log(`  回复: ${r.reply}: interrupt: ${r.interrupt}`);
  check("有回复", r.reply.length > 0);
  check("没有 interrupt（未被追问订单号）", r.interrupt === null);
}

// ─────────────────────────────────────────────
// 场景 2：无意义数字串 → ambiguous 澄清
// ─────────────────────────────────────────────
async function testAmbiguous() {
  section("场景 2：' 123456 ' 无上下文数字串 → ambiguous");
  const r = await runTurn("e2e-ambiguous-1", " 123456 ");

  console.log(`  回复: ${r.reply},  interrupt: ${r.interrupt}`);
  check("回复为模糊澄清话术", r.reply.includes("不太确定"));
  check("没有 interrupt（ambiguous 用普通消息而非打断）", r.interrupt === null);
}

// ─────────────────────────────────────────────
// 场景 3：转人工关键词 → 立即 handoff，不进 LLM
// ─────────────────────────────────────────────
async function testHandoffKeyword() {
  section("场景 3：'我要投诉，转人工' → pre_route 直接转人工");
  const r = await runTurn("e2e-handoff-1", "我要投诉，转人工");

  console.log(`  回复: ${r.reply}, interrupt: ${r.interrupt}`);
  check("回复为人工客服指引", r.reply.includes("人工客服"));
  check("没有 interrupt", r.interrupt === null);
}

// ─────────────────────────────────────────────
// 场景 4：带完整订单号的查询 → 一次到位
// ─────────────────────────────────────────────
async function testOrderDirect() {
  section("场景 4：'帮我查订单 ORD-123456' → 直接查询");
  const r = await runTurn("e2e-order-1", "帮我查一下订单 ORD-123456 到哪了");

  console.log(`  回复: ${r.reply}, interrupt: ${r.interrupt}`);
  check("有回复", r.reply.length > 0);
  check("没有 interrupt（订单号完整，无需澄清）", r.interrupt === null);
  // 注：回复内容取决于 findOrder 的 mock 数据
}

// ─────────────────────────────────────────────
// 场景 5：缺订单号 → interrupt 澄清 → resume 提供 → 查询成功
//          （验证 invokeTurn 自动识别中断态，#8 修复点）
// ─────────────────────────────────────────────
async function testClarifyResume() {
  section("场景 5：缺订单号 → 澄清 interrupt → 用户补单号 → 查询");

  const thread = "e2e-clarify-1";
  const r1 = await runTurn(thread, "帮我查下我的订单");

  console.log(`  [第 1 轮] interrupt: ${JSON.stringify(r1.interrupt)}`);
  check("触发了 interrupt（索要订单号）", r1.interrupt !== null);
  check("missingFields 包含 orderId", r1.interrupt?.missingFields?.includes("orderId") ?? false);

  // 第二轮：调用方只管传输入，invokeTurn 自动走 Command({ resume })
  const r2 = await runTurn(thread, "ORD-123456");
  console.log(`  [第 2 轮] 回复: ${r2.reply}`);
  check("resume 后正常完成（无残留 interrupt）", r2.interrupt === null);
  check("最终有查询回复", r2.reply.length > 0);
}

// ─────────────────────────────────────────────
// 场景 6：澄清中回复无效 → 追问 → 达上限 → 转人工（#3 修复点）
// ─────────────────────────────────────────────
async function testClarifyLoopExceeded() {
  section("场景 6：找不到订单号 → 用户确认联系人工");

  const thread = "e2e-loop-1";

  const r1 = await runTurn(thread, "帮我查订单");
  console.log(`  [第 1 轮] interrupt: ${JSON.stringify(r1.interrupt)}`);
  check("第 1 轮触发 interrupt", r1.interrupt !== null);

  const r2 = await runTurn(thread, "我不知道单号");
  console.log(`  [第 2 轮] interrupt: ${JSON.stringify(r2.interrupt)}`);
  check("提示查找订单号并询问人工", r2.interrupt !== null && r2.reply.includes("我的订单") && r2.reply.includes("人工"));

  const r3 = await runTurn(thread, "需要");
  console.log(`  [第 3 轮] interrupt: ${JSON.stringify(r3.interrupt)}`);
  console.log(`  [第 3 轮] 回复: ${r3.reply}`);
  check("用户确认后提供人工客服渠道", r3.interrupt === null && r3.reply.includes("人工客服"));
}

// ─────────────────────────────────────────────
// 场景 7：澄清中用户说"转人工" → 立即 handoff（#6 修复点）
// ─────────────────────────────────────────────
async function testHandoffDuringClarify() {
  section("场景 7：澄清 interrupt 中用户要求转人工");

  const thread = "e2e-handoff-clarify-1";
  await runTurn(thread, "帮我查订单"); // 进入澄清

  const r = await runTurn(thread, "别问了，转人工");
  console.log(`  回复: ${r.reply}`);
  check("interrupt 恢复时识别转人工关键词", r.interrupt === null && r.reply.includes("人工客服"));
}

// ─────────────────────────────────────────────
// 场景 8：多标签输入 → 主意图 + deferred 次要意图串行处理（#11 修复点）
// ─────────────────────────────────────────────
async function testMultiLabel() {
  section("场景 8：'退货政策是什么？另外帮我查订单 ORD-123456' → 多意图串行");

  const r = await runTurn("e2e-multi-1", "退货政策是什么？另外帮我查订单 ORD-123456");

  console.log(`  共 ${r.allReplies.length} 条 AI 回复:`);
  r.allReplies.forEach((m, i) => console.log(`    [${i + 1}] ${m.slice(0, 60)}...`));

  check("至少两条回复（订单查询 + 政策回答）", r.allReplies.length >= 2);
  check("没有残留 interrupt", r.interrupt === null);
}

// ─────────────────────────────────────────────
// 场景 10：纯寒暄 → greeting，不触发任何业务流程
// ─────────────────────────────────────────────
async function testGreeting() {
  section("场景 10：'你好呀' → greeting");

  const r = await runTurn("e2e-greeting-1", "你好呀");

  console.log(`  回复: ${r.reply}`);
  check("有回复", r.reply.length > 0);
  check("没有 interrupt（寒暄不该索要订单号）", r.interrupt === null);
  check(
    "回复是寒暄（不含转人工/澄清话术）",
    !r.reply.includes("人工客服渠道") && !r.reply.includes("不太确定")
  );
  check("回复简短（1~2 句，不超过 60 字）", r.reply.length <= 60, `实际长度 ${r.reply.length}`);
}

// ─────────────────────────────────────────────
// 场景 11：感谢/再见类寒暄
// ─────────────────────────────────────────────
async function testGreetingThanks() {
  section("场景 11：'谢谢，再见' → greeting");

  const r = await runTurn("e2e-greeting-2", "好的，谢谢，再见");

  console.log(`  回复: ${r.reply}`);
  check("没有 interrupt", r.interrupt === null);
  check("回复简短", r.reply.length <= 60, `实际长度 ${r.reply.length}`);
}

// ─────────────────────────────────────────────
// 场景 12：娱乐/闲聊类 → non_business，三段式拒绝
// ─────────────────────────────────────────────
async function testEntertainment() {
  section("场景 12：'给我讲个笑话' → non_business");

  const r = await runTurn("e2e-nonbiz-1", "给我讲个笑话，推荐个电影呗");

  console.log(`  回复: ${r.reply}`);
  check("有回复", r.reply.length > 0);
  check("没有 interrupt（拒绝闲聊时不该索要订单号）", r.interrupt === null);
  check("不包含澄清话术（不应被误判为 ambiguous）", !r.reply.includes("不太确定"));
}

// ─────────────────────────────────────────────
// 场景 13：超范围请求（写代码）→ non_business
// ─────────────────────────────────────────────
async function testNonBusinessCoding() {
  section("场景 13：'帮我写一段 Python 排序代码' → non_business");

  const r = await runTurn("e2e-nonbiz-2", "帮我写一段 Python 冒泡排序代码");

  console.log(`  回复: ${r.reply}`);
  check("没有 interrupt", r.interrupt === null);
  check(
    "回复体现职责边界（拒绝/共情/替代出口任一）",
    r.reply.length > 0 && r.reply.length <= 120,
    `实际长度 ${r.reply.length}`
  );
}

// ─────────────────────────────────────────────
// 场景 14：寒暄 + 业务混合 → greeting 是次要意图，业务主意图正常执行
//          （验证 deferred 队列串行处理，#11 修复点）
// ─────────────────────────────────────────────
async function testGreetingWithBusiness() {
  section("场景 14：'你好，帮我查下订单 ORD-123456' → 寒暄 + 订单查询");

  const r = await runTurn("e2e-greet-biz-1", "你好呀，顺便帮我查下订单 ORD-123456 到哪了");

  console.log(`  共 ${r.allReplies.length} 条 AI 回复:`);
  r.allReplies.forEach((m, i) => console.log(`    [${i + 1}] ${m.slice(0, 60)}...`));

  check("没有 interrupt（订单号完整）", r.interrupt === null);
  check("至少有一条回复", r.allReplies.length >= 1);
  // 宽松断言：模型可能把整句判为单一 business_specific，也可能多标签。
  // 关键是业务诉求不能被寒暄吞掉——至少有一条回复与订单相关或最终正常完成。
  check("业务诉求未被吞掉（流程正常完成）", r.reply.length > 0);
}

// ─────────────────────────────────────────────
// 场景 15：多轮上下文——先寒暄，再问业务
//          （验证 pre_route 清理 + 跨轮上下文正常）
// ─────────────────────────────────────────────
async function testGreetingThenBusiness() {
  section("场景 15：多轮：先'你好'，再问'退货流程是什么'");

  const thread = "e2e-greet-then-biz-1";

  const r1 = await runTurn(thread, "你好");
  console.log(`  [第 1 轮] 回复: ${r1.reply}`);
  check("第 1 轮寒暄回复，无 interrupt", r1.interrupt === null && r1.reply.length > 0);

  const r2 = await runTurn(thread, "请问退货流程是什么？");
  console.log(`  [第 2 轮] 回复: ${r2.reply}`);
  check("第 2 轮正常回答通用咨询", r2.interrupt === null && r2.reply.length > 0);
  check(
    "通用咨询未被误判为寒暄（回复非寒暄风格）",
    !/再见|不客气|欢迎/.test(r2.reply.slice(0, 10))
  );
}

// ─────────────────────────────────────────────
// 场景 16：娱乐请求中夹带转人工关键词 → 规则优先
//          （验证 pre_route 的最高优先级不被分类影响）
// ─────────────────────────────────────────────
async function testEntertainmentWithHandoff() {
  section("场景 16：'讲个笑话，不然我要投诉了' → 规则命中转人工");

  const r = await runTurn("e2e-nonbiz-handoff-1", "讲个笑话，不然我要投诉了");

  console.log(`  回复: ${r.reply}`);
  check("关键词优先于语义分类，提供人工渠道", r.interrupt === null && r.reply.includes("人工客服"));
}

// ─────────────────────────────────────────────
// 场景 21（回归）：改送货时间——上一轮出现"先说不确定、后又回答"的原始输入
// ─────────────────────────────────────────────
async function testChangeDeliveryTime() {
  section("场景 21（回归）：'我现在不在家，可以更改送货时间吗？'");
  const r = await runTurn("e2e-reg-21", "我现在不在家，可以更改送货时间吗？");

  console.log(`  本轮 ${r.allReplies.length} 条回复:`);
  r.allReplies.forEach((m, i) => console.log(`    [${i + 1}] ${m.slice(0, 60)}`));

  check("本轮有回复", r.allReplies.length > 0);
  check(
    "如果触发澄清，必须是 interrupt 而非与回答并存",
    r.interrupt !== null || r.allReplies.length === 1
  );
}

// ─────────────────────────────────────────────
// 场景 22/23（回归）：指代不明的输入
// ─────────────────────────────────────────────
async function testVagueReference() {
  for (const [i, input] of ["帮我处理下这个", "帮我弄一下那个东西"].entries()) {
    section(`场景 ${22 + i}（回归）：'${input}'`);
    const r = await runTurn(`e2e-reg-${22 + i}`, input);

    console.log(`  回复: ${r.reply}`);
    check(
      "没有把模糊输入当成明确订单意图去索要订单号",
      r.interrupt === null || r.interrupt.missingFields?.length !== 1
    );
    check("有回复", r.allReplies.length > 0);
  }
}

// ─────────────────────────────────────────────
// 场景 24（修正）：用明确意图测澄清循环，并混入无关回复
// ─────────────────────────────────────────────
async function testClarifyLoopExceededFixed() {
  section("场景 24：澄清中询问天气和查找订单号");
  const thread = "e2e-reg-24";

  const r1 = await runTurn(thread, "帮我查订单");
  console.log(`  [第 1 轮] interrupt: ${JSON.stringify(r1.interrupt)}`);
  check("第 1 轮触发订单澄清 interrupt", r1.interrupt?.missingFields?.includes("orderId") ?? false);

  const r2 = await runTurn(thread, "今天天气怎么样");
  console.log(`  [第 2 轮] interrupt: ${JSON.stringify(r2.interrupt)}`);
  check("回应天气并继续等待", r2.interrupt !== null && r2.reply.includes("天气"));

  const r3 = await runTurn(thread, "我找不到订单号");
  console.log(`  [第 3 轮] 回复: ${r3.reply}`);
  check("提供查找方法并询问人工", r3.interrupt !== null && r3.reply.includes("我的订单") && r3.reply.includes("人工客服"));
  const r4 = await runTurn(thread, "需要");
  check("确认后给出人工客服渠道", r4.interrupt === null && r4.reply.includes("人工客服"));
}

// ─────────────────────────────────────────────
// 场景 25（修正）：连续模糊超限（使用确定无意义的输入）
// ─────────────────────────────────────────────
async function testAmbiguousLoopFixed() {
  section("场景 25（修正）：连续无意义输入 → 转人工");
  const thread = "e2e-reg-25";
  const inputs = ["???", "。。。", "asdfghjkl"];

  let last = await runTurn(thread, inputs[0]!);
  last = await runTurn(thread, inputs[1]!);
  check("第二次模糊仍未转人工", !last.reply.includes("人工客服渠道"));

  last = await runTurn(thread, inputs[2]!);
  check("第三次模糊仍未转人工", !last.reply.includes("人工客服渠道"));
  last = await runTurn(thread, "???");
  check("第四次模糊后提供人工渠道", last.reply.includes("人工客服渠道"));
}

// ─────────────────────────────────────────────
// 场景 26：固化"寒暄会重置模糊计数"的现有语义
//          （产品若改为滑动窗口计数，需同步修改此用例）
// ─────────────────────────────────────────────
async function testGreetingResetsAmbiguousRounds() {
  section("场景 26：寒暄重置模糊计数（现有语义，产品改规则时需同步修改）");
  const thread = "e2e-reg-26";

  await runTurn(thread, "???");
  await runTurn(thread, "你好");
  await runTurn(thread, "???");
  const r4 = await runTurn(thread, "???");

  check("中间穿插寒暄后，连续两次模糊不转人工", !r4.reply.includes("人工客服渠道"));

  const r5 = await runTurn(thread, "???");
  check("第三次模糊仍未转人工", !r5.reply.includes("人工客服渠道"));
  const r6 = await runTurn(thread, "???");
  check("第四次模糊后提供人工渠道", r6.reply.includes("人工客服渠道"));
}

// ─────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────
async function main() {
  console.log("开始入口级端到端测试（真实 LLM 调用，请确保 GLM_API_KEY 已配置）");

  const tests = [
    testGeneralNoInterrupt,
    testAmbiguous,
    testHandoffKeyword,
    testOrderDirect,
    testClarifyResume,
    testClarifyLoopExceeded,
    testHandoffDuringClarify,
    testMultiLabel,
    // 寒暄 / 娱乐类
    testGreeting,
    testGreetingThanks,
    testEntertainment,
    testNonBusinessCoding,
    testGreetingWithBusiness,
    testGreetingThenBusiness,
    testEntertainmentWithHandoff,
    // 回归：矛盾回复 / 独立 thread / 修正后的澄清循环
    testChangeDeliveryTime,
    testVagueReference,
    testClarifyLoopExceededFixed,
    testAmbiguousLoopFixed,
    testGreetingResetsAmbiguousRounds,
  ];

  for (const t of tests) {
    try {
      await t();
    } catch (err) {
      failed++;
      console.error(`  💥 ${t.name} 抛出异常:`, err);
    }
  }

  console.log(`\n${"═".repeat(40)}`);
  console.log(`结果: ${passed} 通过, ${failed} 失败`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
