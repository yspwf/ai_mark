import { ChatOpenAI } from "@langchain/openai";
import { GLM_API_KEY, BASE_URL, MODEL_NAME } from "./config";

if (!GLM_API_KEY) {
  throw new Error("缺少环境变量 GLM_API_KEY，请在 .env 或部署环境中配置");
}

export const llm: ChatOpenAI = new ChatOpenAI({
  model: MODEL_NAME,
  apiKey: GLM_API_KEY,
  temperature: 0,
  configuration: { baseURL: BASE_URL },
  maxRetries: 2,        // ★ 加这一行：5xx/超时/连接重置自动指数退避重试
  timeout: 30_000,       // ★ 顺手加：单次调用超时上限，防挂死
});
