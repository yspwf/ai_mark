/**
 * 控制流关键词规则（第 1 层：高精度快路径）。
 *
 * 收录原则：只收"命中即正确"的高精度词。
 * 有歧义的词（如"算了"——"算了还是查吧"会误杀）一律不收，
 * 漏掉的表达由第 3 层 LLM 兜底（见 resume-classifier.ts）。
 */
export const CONTROL_RULES = {
  /** 用户想转人工（补充 HANDOFF_KEYWORDS 之外的自然表达） */
  handoff: {
    keywords: ["转人工", "人工客服", "投诉", "要人工"],
  },
  /** 用户想放弃当前流程（注意：不含"算了"等歧义词） */
  cancel: {
    keywords: ["取消", "不查了", "不用了"],
  },
} as const;

export function matchHandoffKeyword(input: string): boolean {
  return CONTROL_RULES.handoff.keywords.some((k) => input.includes(k));
}

export function matchCancelKeyword(input: string): boolean {
  return CONTROL_RULES.cancel.keywords.some((k) => input.includes(k));
}
