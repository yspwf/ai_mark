// import type { CSStateType } from "./state";

// export function afterUnderstand(): "decide" {
//   return "decide";
// }

// export function actionRoute(state: CSStateType): string {
//   return state.action ?? "clarify";
// }

// export const actionEdges = {
//   ask_order: "ask_order",
//   help_order: "help_order",
//   query_order: "query_order",
//   answer_new: "answer_new",
//   resume_order: "resume_order",
//   cancel: "cancel",
//   handoff: "handoff",
//   chat: "chat",
//   clarify: "clarify",
//   honest_decline: "honest_decline",
//   apologize: "apologize",
//   introduce_capabilities: "introduce_capabilities",
// } as const;



// import type { CSStateType } from "./state";

// export function afterUnderstand(): "decide" {
//   return "decide";
// }

// /**
//  * ★ 兜底从 "clarify" 改为 "chat"：
//  * action 为空说明 decide 没正常跑完，此时走 clarify 会依赖 state.turn!（可能为
//  * undefined 而崩），chat 无状态依赖，最安全。
//  */
// export function actionRoute(state: CSStateType): string {
//   return state.action ?? "chat";
// }

// export const actionEdges = {
//   ask_order: "ask_order",
//   help_order: "help_order",
//   query_order: "query_order",
//   answer_new: "answer_new",
//   resume_order: "resume_order",
//   cancel: "cancel",
//   handoff: "handoff",
//   chat: "chat",
//   clarify: "clarify",
//   honest_decline: "honest_decline",
//   apologize: "apologize",
//   introduce_capabilities: "introduce_capabilities",
//   use_tools: "use_tools", // ★
//   write_confirm: "write_confirm", // ★
//   execute_write: "execute_write", // ★
// } as const;



import type { CSStateType } from "./state";

/** understand 之后永远走 decide */
export function afterUnderstand(_state: CSStateType): "decide" {
  return "decide";
}

/** decide 写好的 action 就是路由目标；兜底 clarify */
export function actionRoute(state: CSStateType): string {
  return state.action ?? "clarify";
}

/** action → 节点名映射（和 graph.ts 的 addNode 一一对应）。
 *  ★ 必须 as const：让每个值保持字面量类型（"ask_order" 而非 string），
 *    才能满足 addConditionalEdges 对"已注册节点名"的类型要求 */
export const actionEdges = {
  ask_order: "ask_order",
  help_order: "help_order",
  query_order: "query_order",
  answer_new: "answer_new",
  resume_order: "resume_order",
  cancel: "cancel",
  handoff: "handoff",
  chat: "chat",
  clarify: "clarify",
  honest_decline: "honest_decline",
  apologize: "apologize",
  introduce_capabilities: "introduce_capabilities",
  use_tools: "use_tools",
  write_confirm: "write_confirm",
  execute_write: "execute_write",
  account_recovery: "account_recovery",
  fill_slot: "fill_slot",
  ask_slot: "ask_slot",
  recommend_product: "recommend_product", // ★ 新增
  scenario_match: "scenario_match", // ★ 新增
  activate_intent: "activate_intent",
  reassure: "reassure",
  retain: "retain",
} as const;
