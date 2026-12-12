import type { BaseMessage } from "@langchain/core/messages";

/** AI 消息标记，用于识别消息类型，不依赖回复文案 */
export const MSG_NAME = {
  ambiguous: "ambiguous_clarify",
  handoff: "handoff",
  /** 仅测试使用：代表 interrupt payload 里的提问/回答 */
  interrupt: "interrupt_question",
} as const;


export type ReplyViolation = { rule: string; detail: string };

/**
 * 取本轮的 AI 回复：最后一条用户消息之后的所有 AI 消息。
 * 澄清 interrupt 恢复时，历史是 [AI(问题), Human(回复), AI(答复)]，
 * 按最后一条 human 切分，正好只取到真正的答复。
 */
export function getTurnReplies(messages: BaseMessage[]): BaseMessage[] {
  const lastHumanIdx = messages.map((m) => m.getType()).lastIndexOf("human");
  return messages.slice(lastHumanIdx + 1).filter((m) => m.getType() === "ai");
}

/**
 * 本轮回复一致性检查：
 *  R1 模糊澄清必须单独出现，同一轮不能再有业务回答
 *  R2 转人工话术之后/之前不能夹带业务回答或模糊澄清
 *  R3 本轮必须有回复
 */
export function reviewTurnReplies(replies: BaseMessage[]): ReplyViolation[] {
  const violations: ReplyViolation[] = [];
  const isMarked = (m: BaseMessage, name: string) => m.name === name;
  const text = (m: BaseMessage) => String(m.content).slice(0, 40);

  const ambiguous = replies.filter((m) => isMarked(m, MSG_NAME.ambiguous));
  const handoffs = replies.filter((m) => isMarked(m, MSG_NAME.handoff));
//   const business = replies.filter(
//     (m) => !isMarked(m, MSG_NAME.ambiguous) && !isMarked(m, MSG_NAME.handoff)
//   );
  const business = replies.filter(
    (m) =>
        !isMarked(m, MSG_NAME.ambiguous) &&
        !isMarked(m, MSG_NAME.handoff) &&
        !isMarked(m, MSG_NAME.interrupt)
    );


  if (replies.length === 0) {
    violations.push({ rule: "R3", detail: "本轮没有任何 AI 回复" });
  }

  if (ambiguous.length > 0 && replies.length > ambiguous.length) {
    violations.push({
      rule: "R1",
      detail: `模糊澄清与其他回复同时出现: ${replies.map(text).join(" | ")}`,
    });
  }

  if (handoffs.length > 0 && (business.length > 0 || ambiguous.length > 0)) {
    violations.push({
      rule: "R2",
      detail: `转人工话术与其他回复同时出现: ${replies.map(text).join(" | ")}`,
    });
  }

  return violations;
}
