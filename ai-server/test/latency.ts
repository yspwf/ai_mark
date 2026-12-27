import { ChatOpenAI } from "@langchain/openai";
import { z } from "zod";

export const GLM_API_KEY = "pk-bnrbthbmvkvxegstscknxiipbelullhrmkbhtivlaqobjweg";
export const BASE_URL = "https://api.siliconflow.cn/v1";
export const MODEL_NAME = "zai-org/GLM-5.3-Flash";


const base = {
  model: MODEL_NAME,
  temperature: 0,
  maxRetries: 0,
  timeout: 60_000,
  configuration: {
    baseURL: BASE_URL,
    apiKey: GLM_API_KEY,
  },
};

const llm = new ChatOpenAI(base);


(async ()=>{
const plain: number[] = [];
const withSignal: number[] = [];

for (let i = 0; i < 5; i++) {
  // 交替执行，排除先后顺序影响
  let t = Date.now();
  await llm.invoke("你好");
  plain.push(Date.now() - t);

  t = Date.now();
  await llm.invoke("你好", { signal: new AbortController().signal });
  withSignal.push(Date.now() - t);
}

const stat = (a: number[]) =>
  `min=${Math.min(...a)} max=${Math.max(...a)} avg=${Math.round(a.reduce((x, y) => x + y, 0) / a.length)}`;

console.log("无 signal:", stat(plain));
console.log("有 signal:", stat(withSignal));
})()

// async function bench(label: string, fn: () => Promise<unknown>) {
//   const t = Date.now();
//   try {
//     const r = await fn();
//     console.log(`✅ ${label}: ${Date.now() - t}ms`);
//     return r;
//   } catch (e) {
//     console.log(`❌ ${label}: ${Date.now() - t}ms — ${(e as Error).message}`);
//     return null;
//   }
// }

// (async ()=>{
//     await bench("1. 最短提示词", () => llm.invoke("你好"));
//     await bench("2. 带 signal", () =>
//     llm.invoke("你好", { signal: new AbortController().signal })
//     );
//     await bench("3. 结构化输出", () =>
//     llm.withStructuredOutput(z.object({ a: z.string() })).invoke("随便说个词")
//     );
//     await bench("4. 长提示词(3KB)", () =>
//     llm.invoke("请复述以下规则：".padEnd(3000, "测试") + "\n只回复OK")
//     );
// })()
