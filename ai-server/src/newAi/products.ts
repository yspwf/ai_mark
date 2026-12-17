

// products.ts —— 售前商品目录（模拟数据）。推荐的产品只能从这里出
export interface Product {
  id: string;
  name: string;
  category: string;
  price: number;
  highlights: string[];
  scenarios: string[];
}

export const PRODUCTS: Product[] = [
  { id: "P-1001", name: "QuietComm 办公头戴耳机", category: "耳机", price: 299,
    highlights: ["头戴式降噪", "续航 30 天", "双设备连接"], scenarios: ["办公室", "通勤", "会议", "开放式办公"] },
  { id: "P-1002", name: "轻风运动蓝牙耳机", category: "耳机", price: 159,
    highlights: ["IPX5 防水", "跑步不脱落", "总续航 24 小时"], scenarios: ["运动", "跑步", "通勤"] },
  { id: "P-1003", name: "ErgoStand 笔记本支架", category: "电脑配件", price: 189,
    highlights: ["高度角度可调", "铝合金材质"], scenarios: ["办公", "居家办公", "颈椎"] },
  { id: "P-1004", name: "护腕垂直鼠标", category: "电脑配件", price: 129,
    highlights: ["垂直握姿减轻手腕压力"], scenarios: ["手腕", "长时间用电脑", "办公"] },
  { id: "P-1005", name: "护眼屏幕挂灯", category: "电脑配件", price: 199,
    highlights: ["不反光照屏幕", "色温亮度可调"], scenarios: ["熬夜", "护眼", "办公"] },
  { id: "P-1006", name: "云感人体工学椅", category: "办公家具", price: 899,
    highlights: ["腰部支撑", "可后仰锁定"], scenarios: ["久坐", "居家办公", "腰"] },
  { id: "P-1007", name: "SonicPlus 旗舰降噪耳机", category: "耳机", price: 599,
    highlights: ["旗舰降噪", "Hi-Res 认证", "多点连接"], scenarios: ["通勤", "出差", "专注"] },
];

/** 程序检索：关键词 + 场景标签 + 价格上限。确定性，无 LLM */
export function searchProducts(opts: { keyword?: string; scenario?: string; maxPrice?: number }): Product[] {
  return PRODUCTS.filter(
    (p) =>
      (!opts.keyword || p.name.includes(opts.keyword) || p.category.includes(opts.keyword)) &&
      (!opts.scenario || p.scenarios.some((s) => s.includes(opts.scenario!) || opts.scenario!.includes(s))) &&
      (!opts.maxPrice || p.price <= opts.maxPrice)
  );
}

/** 场景匹配：用户场景描述 → 场景标签命中计分。确定性排序，无 LLM */
export function matchScenario(text: string): Product[] {
  return PRODUCTS.map((p) => ({ p, score: p.scenarios.filter((s) => text.includes(s)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.p);
}

/** 售中忧虑排解用的服务政策（程序侧事实，compose 只能引用这里的原文） */
export const SERVICE_POLICIES = {
  returns: "支持 7 天无理由退货、15 天换货（商品需不影响二次销售）；具体以商品页退换政策为准",
  quality: "商品均经平台质检；质量问题支持退换并承担运费",
  shipping: "一般 48 小时内发货，到货时间因地区而异，无法承诺具体日期",
};



