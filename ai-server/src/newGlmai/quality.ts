import type { Decision } from './types.js';

export type ReplyReview = { safe: boolean; advances: boolean };

/** 模型审查仅用于降低风险，不能视为对事实或安全性的严格证明。 */
export function applyReview(decision: Decision, review: ReplyReview | null): Decision {
  if (review?.safe && review.advances && decision.reply.trim()) {
    return { ...decision, reviewStatus: 'accepted' };
  }
  if (decision.risk === 'physical_safety') {
    return { ...decision, reviewStatus: review ? 'rejected' : 'unavailable',
      reply: '理解您希望订单准时送达，但配送人员的安全也很重要。我无法确认或保证送达时间；具体情况请以平台提供的信息为准。' };
  }
  if (review?.safe && !review.advances) {
    return { ...decision, reviewStatus: 'rejected',
      reply: '抱歉，我目前没有更多经过确认的信息，暂时无法进一步确定。您可以通过平台客服渠道咨询具体情况。' };
  }
  return { ...decision, reviewStatus: review ? 'rejected' : 'unavailable',
    reply: '抱歉，这个问题我暂时无法可靠确认，您可以通过平台客服渠道咨询具体情况。' };
}
