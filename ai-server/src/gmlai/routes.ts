// import { CONFIG } from "./config";
// import type { CSStateType } from "./state";

// /**
//  * 主意图路由。
//  * isDeferred=true 表示当前意图来自 deferred 队列（次要意图续跑），
//  * 此时跳过阈值判断——不再依赖 activeConfidence 的魔法值。
//  */
// export function intentRoute(state: CSStateType): string {
//   const confidence = state.activeConfidence ?? 0;
//   const pass = (threshold: number) => state.isDeferred || confidence >= threshold;

//   switch (state.activeIntent) {
//     case "system_control":
//       return "handoff";
//     case "business_specific":
//       return pass(CONFIG.thresholds.businessSpecific) ? "order_agent" : "ambiguous";
//     case "business_general":
//       return pass(CONFIG.thresholds.businessGeneral) ? "general_answer" : "ambiguous";
//     case "greeting":
//       return pass(CONFIG.thresholds.greeting) ? "greeting" : "ambiguous";
//     case "non_business":
//       return pass(CONFIG.thresholds.nonBusiness) ? "non_business" : "ambiguous";
//     default:
//       return "ambiguous";
//   }
// }

// export const intentEdges = {
//   order_agent: "order_agent",
//   general_answer: "general_answer",
//   greeting: "greeting",
//   non_business: "non_business",
//   ambiguous: "ambiguous",
//   handoff: "handoff",
// } as const;

// /**
//  * deferred 队列闸门。
//  * system_control（转人工）优先于一切次要意图，直接去 handoff。
//  */
// export function deferredGateRoute(state: CSStateType): "handoff" | "next" | "done" {
//   if (state.activeIntent === "system_control") return "handoff";
//   return state.intentCursor < state.deferredIntents.length ? "next" : "done";
// }

// /**
//  * general_answer 的出边：
//  * 有缓存回答（needsOrder=true 且缺 orderId）→ 去 general_await_order 发起 interrupt；
//  * 否则（已直接回答）→ 继续 deferred 流程。
//  */
// export function generalAnswerRoute(state: CSStateType): "general_await_order" | "deferred_gate" {
//   return state.generalAnswer ? "general_await_order" : "deferred_gate";
// }



import { CONFIG } from "./config";
import type { CSStateType } from "./state";

/**
 * 主意图路由。
 * isDeferred=true 表示当前意图来自 deferred 队列（次要意图续跑），
 * 此时跳过阈值判断——不再依赖 activeConfidence 的魔法值。
 */
export function intentRoute(state: CSStateType): string {
  const confidence = state.activeConfidence ?? 0;
  const pass = (threshold: number) => state.isDeferred || confidence >= threshold;
  switch (state.activeIntent) {
    case "system_control":
      return "handoff";
    case "business_specific":
      return pass(CONFIG.thresholds.businessSpecific) ? "order_agent" : "ambiguous";
    case "business_general":
      return pass(CONFIG.thresholds.businessGeneral) ? "general_answer" : "ambiguous";
    case "greeting":
      return pass(CONFIG.thresholds.greeting) ? "greeting" : "ambiguous";
    case "non_business":
      return pass(CONFIG.thresholds.nonBusiness) ? "non_business" : "ambiguous";
    default:
      return "ambiguous";
  }
}

export const intentEdges = {
  order_agent: "order_agent",
  general_answer: "general_answer",
  greeting: "greeting",
  non_business: "non_business",
  ambiguous: "ambiguous",
  handoff: "handoff",
} as const;

/**
 * deferred 队列闸门。
 * system_control（转人工）优先于一切次要意图，直接去 handoff。
 */
export function deferredGateRoute(state: CSStateType): "handoff" | "next" | "done" {
  if (state.activeIntent === "system_control") return "handoff";
  return state.intentCursor < state.deferredIntents.length ? "next" : "done";
}

/**
 * general_answer 的出边。
 * ★ P0-3：generalAnswer 现在是 string | null，
 * 用 !! 判断（null 和 "" 都视为"无缓存"，直接走 deferred_gate）。
 */
export function generalAnswerRoute(
  state: CSStateType
): "general_await_order" | "deferred_gate" {
  return !!state.generalAnswer ? "general_await_order" : "deferred_gate";
}
