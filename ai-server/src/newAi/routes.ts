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

import type { CSStateType } from "./state";

export function afterUnderstand(): "decide" {
  return "decide";
}

/**
 * ★ 兜底从 "clarify" 改为 "chat"：
 * action 为空说明 decide 没正常跑完，此时走 clarify 会依赖 state.turn!（可能为
 * undefined 而崩），chat 无状态依赖，最安全。
 */
export function actionRoute(state: CSStateType): string {
  return state.action ?? "chat";
}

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
  use_tools: "use_tools", // ★
  write_confirm: "write_confirm", // ★
  execute_write: "execute_write", // ★
} as const;
