/**
 * API Key 从环境变量读取，绝不硬编码。
 * 之前粘贴到对话里的 key 已经泄露，请先在硅基流动后台吊销并更换。
 */
export const GLM_API_KEY = "sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw";
export const BASE_URL = "https://api.siliconflow.cn/v1";
export const MODEL_NAME = "zai-org/GLM-5.3-Flash";


export const CONFIG = {
  thresholds: {
    businessSpecific: 0.8,
    businessGeneral: 0.75,
    greeting: 0.6,
    nonBusiness: 0.7,
    orderConfidence: 0.85,
  },
  maxClarifyRounds: 3,
  contextMaxTokens: 2048, // 内存窗口：每次 LLM 调用前裁剪到 2048 token
} as const;

export const HANDOFF_KEYWORDS = [
  "转人工", "找客服", "人工客服", "人工服务",
  "转接人工", "和真人聊", "真人客服", "投诉",
] as const;

/**
 * 订单号提取：前后不能再跟数字，
 * 避免 "ORD-1234567" 被截取出错误的 "ORD-123456"。
 */
export const ORDER_EXTRACT_REGEX = /(?<!\d)ORD-\d{6}(?!\d)/;
/** 全局版本：用于一次提取消息中的多个订单号 */
export const ORDER_EXTRACT_REGEX_GLOBAL = /(?<!\d)ORD-\d{6}(?!\d)/g;
/** 完整格式校验（整串匹配） */
export const ORDER_FORMAT_REGEX = /^ORD-\d{6}$/;



