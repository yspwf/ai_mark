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
  maxClarifyRounds: 2,
  contextMaxTokens: 2048, // 内存窗口：每次 LLM 调用前裁剪到 2048 token
} as const;

export const HANDOFF_KEYWORDS = [
  "转人工", "找客服", "人工客服", "人工服务",
  "转接人工", "和真人聊", "真人客服", "投诉",
] as const;

export const ORDER_EXTRACT_REGEX = /ORD-\d{6}/;
export const ORDER_FORMAT_REGEX = /^ORD-\d{6}$/;