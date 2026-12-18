// promotions.ts —— 促销事实（模拟）。意向激活的话术只能引用这里的内容
// 红线：促销和商品一样是"事实类内容"——LLM 编一个折扣就是事故
export interface Promotion {
  id: string;
  title: string;
  rule: string;
  endsAt: string;
}

export const PROMOTIONS: Promotion[] = [
  { id: "PR-01", title: "全场满 300 减 30", rule: "结算时订单满 ¥300 自动立减 30 元", endsAt: "本月底" },
  { id: "PR-02", title: "新客首单礼", rule: "首次下单自动减 10 元", endsAt: "长期有效" },
];

export const currentPromotions = (): Promotion[] => PROMOTIONS;
