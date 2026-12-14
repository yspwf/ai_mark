export const GLM_API_KEY = "sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw";
export const BASE_URL = "https://api.siliconflow.cn/v1";
export const MODEL_NAME = "zai-org/GLM-5.3-Flash";

export const CONFIG = {
  /** 等订单号最多追问几轮后主动给台阶 */
  maxAskRounds: 3,
  /** unclear 连续几轮后收口不再追问 */
  maxClarifyRounds: 3,
  /** 换话题第几次起不再拉回订单话题 */
  maxPullBack: 1,
  /** 连续几次不满后收口（不再推销功能） */
  maxFrustrated: 2,
  /** 连续几次能力拒绝后不再重复推销 */
  maxDecline: 2,
  /** ★ 工具循环上限，防死循环烧 token */
  maxToolSteps: 4,
} as const;

/** 模拟用户。真实接入后应来自登录态/鉴权中间件，订单归属校验用它 */
export const MOCK_USER_ID = "user-demo-001";

/** 唯一保留的"规则"：订单号格式是确定性约束，必须由代码校验 */
export const ORDER_FORMAT_REGEX = /^ORD-\d{6}$/;
export const ORDER_EXTRACT_REGEX = /(?<!\d)ORD-\d{6}(?!\d)/;
