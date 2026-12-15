import { buildGraph } from "./graph";
import { invokeTurn } from "./client";
import type { BrainDeps, UnderstandContext } from "./brain1";
import type { OrderResult } from "./order-repository";
import type { TurnUnderstandingType } from "./state";

/** 逐轮脚本 + 记录每轮 understand 收到的账本，用于断言计数器 */
function fakeBrain(script: TurnUnderstandingType[], orders: Record<string, OrderResult> = {}) {
  let i = 0;
  const ctxLog: UnderstandContext[] = [];
  const brain: BrainDeps = {
    understand: async (_h, ctx) => {
      ctxLog.push(ctx);
      return script[Math.min(i++, script.length - 1)]!;
    },
    compose: async (_h, instruction) => `[回复|${instruction.slice(0, 14)}]`,
    findOrder: async (orderId) => orders[orderId] ?? { status: "not_found", orderId },
  };
  return { brain, ctxLog };
}

let pass = 0, fail = 0;
function check(name: string, cond: boolean) {
  cond ? pass++ : fail++;
  console.log(`${cond ? "✅" : "❌"} ${name}`);
}

async function main() {
  // 场景 1：连续不满分档 + 计数归零
  {
    const { brain, ctxLog } = fakeBrain([
      { intents: ["frustrated"], summary: "不满1" },
      { intents: ["frustrated"], summary: "不满2" }, // 第 2 次 → 收口话术
      { intents: ["greeting"], summary: "你好" },    // 归零
      { intents: ["frustrated"], summary: "又不满" }, // 回到第 1 档
    ]);
    const g = buildGraph(brain);
    const t = "c1";
    const r1 = await invokeTurn(t, "必须准时送达", g);
    check("不满第 1 次：正常道歉话术", r1.display.includes("用户对服务表达了不满"));
    const r2 = await invokeTurn(t, "上刀山下火海", g);
    check("不满第 2 次：收口不推销", r2.display.includes("已连续多次表达不满"));
    check("understand 收到 frustratedCount=1", ctxLog[1]!.frustratedCount === 1);
    await invokeTurn(t, "你好", g);
    const r4 = await invokeTurn(t, "还是不行", g);
    check("寒暄后计数归零，回到第 1 档", r4.display.includes("用户对服务表达了不满"));
  }

  // 场景 2：连续能力拒绝分档
  {
    const { brain, ctxLog } = fakeBrain([
      { intents: ["unsupported"], summary: "拒绝1" },
      { intents: ["unsupported"], summary: "拒绝2" },
    ]);
    const g = buildGraph(brain);
    const t = "c2";
    const r1 = await invokeTurn(t, "我有多少订单", g);
    check("拒绝第 1 次：说明+引导", r1.display.includes("用户请求的事超出系统能力"));
    const r2 = await invokeTurn(t, "联系配送员", g);
    check("拒绝第 2 次：不再推销", r2.display.includes("用户再次请求系统做不到"));
    check("understand 收到 declineCount=1", ctxLog[1]!.declineCount === 1);
  }

  // 场景 3：cancel 区分取消查询 vs 纯告别
  {
    // 无流程在跑 → 纯告别
    const a = fakeBrain([{ intents: ["cancel"], summary: "再见" }]);
    const ga = buildGraph(a.brain);
    const ra = await invokeTurn("c3a", "不想和你再见", ga);
    check("纯告别：不说已取消查询", ra.display.includes("告别或表示不想继续对话"));

    // 有流程在跑 → 确认已停止
    const b = fakeBrain([
      { intents: ["query_order"], summary: "查订单" },
      { intents: ["cancel"], summary: "算了不查了" },
    ]);
    const gb = buildGraph(b.brain);
    const tb = "c3b";
    await invokeTurn(tb, "查订单", gb);
    const rb = await invokeTurn(tb, "不查了", gb);
    check("有查询时取消：确认已停止", rb.display.includes("用户取消了查询"));
    check("取消后 awaiting 清空", rb.awaiting === null);
  }

  // 场景 4：capabilities 意图
  {
    const { brain } = fakeBrain([
      { intents: ["capabilities"], summary: "你能做什么" },
    ]);
    const g = buildGraph(brain);
    const r = await invokeTurn("c4", "你能做什么", g);
    check("capabilities 走能力介绍", r.display.includes("用户询问你能做什么"));
  }

  // 场景 5：clarify 三档 + understand 收到 clarifyRounds
  {
    const { brain, ctxLog } = fakeBrain([
      { intents: ["unclear"], summary: "乱码" },
      { intents: ["unclear"], summary: "乱码" },
      { intents: ["unclear"], summary: "乱码" },
    ]);
    const g = buildGraph(brain);
    const t = "c5";
    const r1 = await invokeTurn(t, "士大夫山豆根", g);
    const r2 = await invokeTurn(t, "sdfas", g);
    const r3 = await invokeTurn(t, "反对敢死队风格", g);
    check("clarify 第 1 档", r1.display.includes("没能理解用户的意思"));
    check("clarify 第 2 档列选项", r2.display.includes("再次没能理解用户"));
    check("clarify 第 3 档收口", r3.display.includes("多次未能理解用户"));
    check("understand 收到 clarifyRounds 递增", ctxLog[2]!.clarifyRounds === 2);
  }

  // 场景 6：订单四态回归
  {
    const cases: Array<[string, OrderResult]> = [
      [
        "ORD-123456",
        {
          status: "found",
          orderId: "ORD-123456",
          orderStatus: "已发货，运输中",
          updatedAt: "2025-01-15 10:30",
        },
      ],
      ["ORD-999999", { status: "not_found", orderId: "ORD-999999" }],
      ["ORD-654321", { status: "forbidden", orderId: "ORD-654321" }],
    ];

    for (const [orderId, result] of cases) {
      const { brain } = fakeBrain(
        [{ intents: ["provide_order_id"], orderIdCandidate: orderId, summary: "单号" }],
        { [orderId]: result }
      );
      const g = buildGraph(brain);
      const r = await invokeTurn(`c6-${orderId}`, orderId, g);
      check(`${result.status}：查询后等待结束`, r.awaiting === null);
    }
  }

  console.log(`\n结果：${pass} 通过, ${fail} 失败`);
  if (fail > 0) process.exit(1);
}

main();
