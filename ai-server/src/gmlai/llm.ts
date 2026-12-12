import { ChatOpenAI } from "@langchain/openai";
import { GLM_API_KEY, BASE_URL, MODEL_NAME } from "./config";

if (!GLM_API_KEY) {
  throw new Error("缺少环境变量 GLM_API_KEY，请在 .env 或部署环境中配置");
}

/**
 * ChatOpenAI 通过 configuration.baseURL 指向 OpenAI 兼容端点。
 * 硅基流动完全兼容 Chat Completions 协议，GLM-5.3-Flash 支持工具调用。
 */
export const llm: ChatOpenAI = new ChatOpenAI({
  model: MODEL_NAME,
  apiKey: GLM_API_KEY,
  temperature: 0,
  configuration: { baseURL: BASE_URL },
});
