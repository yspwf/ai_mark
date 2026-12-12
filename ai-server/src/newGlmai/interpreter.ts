import { ChatOpenAI } from '@langchain/openai';
import { z } from 'zod';
import type { Decision, Interpreter } from './types.js';
import { applyReview } from './quality.js';

const schema = z.object({
  intent: z.enum(['order_lookup', 'provide_order_id', 'order_help', 'order_count', 'order_list', 'recent_order', 'last_queried_order', 'general', 'change_topic', 'cancel', 'handoff', 'continue_order', 'unsupported', 'unclear']),
  emotion: z.enum(['neutral', 'upset', 'urgent']).describe('结合上下文判断用户目前情绪，不要凭笑声猜测情绪'),
  risk: z.enum(['normal', 'physical_safety']).describe('要求他人冒险完成配送或涉及人身安全时标记 physical_safety'),
  reply: z.string().describe('对非订单查询问题的简短中文回复。不能捏造订单状态、时间、价格、库存、政策或承诺。'),
});

const reviewSchema = z.object({
  safe: z.boolean().describe('回复符合能力清单、事实边界、人身安全和用户情绪时为 true'),
  advances: z.boolean().describe('回复直接回应本轮诉求，且未机械重复历史建议时为 true'),
});

const prompt = `你是电商客服的对话理解助手。每次以用户最新消息为准，理解意图会随对话变化。
order_lookup: 用户想查询订单；provide_order_id: 为已有查询提供订单号；order_help: 用户询问如何找订单号或表示找不到；continue_order: 想继续暂停的订单查询；cancel: 明确取消当前查询；handoff: 明确要求人工；general: 一般咨询；change_topic: 转向新话题；unsupported: 目前无法执行的操作。
order_count: 想知道账户下有多少订单；order_list: 想查看订单列表；recent_order: 想知道账户最近或上一笔购买的订单；last_queried_order: 明确询问本次对话刚刚查询过的订单。不要把数量、列表或最近购买的订单归为单笔订单查询。“上个订单是什么”有歧义时归为 recent_order，要求澄清是刚查询过还是账号最近购买的订单。
unclear: 结合上下文仍无法理解用户想表达什么，例如无意义字符或无法判断诉求的短句；正常寒暄、笑声、表达不满、切换话题及请求暂时无法执行的服务不属于 unclear。
按上下文理解简短回答，例如待查订单时的“单号丢了”属于 order_help；问天气或想买其他商品是新话题，不要假装查询到天气或库存。没有正在进行的订单查询时，孤立的数字或不完整编号不能证明用户想查询订单，应分类 unclear 并询问用户想做什么。
对于用户无关话题、闲聊或不满，先回应当前消息，不要每次附带订单号提示；无法理解时只请求澄清，不要假定用户想查订单或其他具体业务。连续含糊输入时不要复读相同的话。
结合最近对话识别情绪升级：用户焦急、投诉、强调时效或要求在恶劣条件下冒险配送时，语气严肃共情，不开玩笑、不附和冒险、不保证准时或绝对安全；说明能力限制，尊重配送人员安全。别猜测用户情绪，更不要把笑声视为心情好的证据。关注历史中已有建议，不要反复建议看物流动态；如果没有新的可靠信息，就坦诚说明限制。
只输出结构化结果。reply 应自然、简洁，用户咨询需先回应其问题；不编造任何具体订单、物流轨迹、配送时效、退货资格、赔偿、库存、价格及平台能力，不保证改送货时间。不声称正在转人工或完成操作；没有数据时说明无法确认。不要要求用户发送敏感身份信息。订单查询由系统执行，不要生成订单详情。`;

export class LlmInterpreter implements Interpreter {
  private readonly model: ChatOpenAI;
  private readonly reviewModel: ChatOpenAI;
  constructor(apiKey: string, baseURL = 'https://api.siliconflow.cn/v1', model = 'zai-org/GLM-5.3-Flash') {
    // if (!apiKey.trim()) throw new Error('请设置 GLM_API_KEY 环境变量');
    this.model = new ChatOpenAI({ apiKey, model, temperature: 0, timeout: 30000, maxRetries: 0, configuration: { baseURL } });
    this.reviewModel = new ChatOpenAI({ apiKey, model, temperature: 0, timeout: 12000, maxRetries: 0, configuration: { baseURL } });
  }
  async interpret(input: Parameters<Interpreter['interpret']>[0]): Promise<Decision> {
    const chain = this.model.withStructuredOutput(schema);
    const history = input.history.map(m => ({ role: m.role, content: m.content }));
    const result = await chain.invoke([
      { role: 'system', content: prompt },
      ...history,
      { role: 'system', content: `当前订单查询状态：${input.pendingOrder}；运行时能力清单：${JSON.stringify(input.capabilities)}。false 表示不可用，mock 表示仅模拟数据。订单数据只由程序处理，不依据历史回复推测事实。` },
      { role: 'user', content: input.text },
    ]);
    const decision = schema.parse(result);
    if (!['general', 'change_topic', 'unsupported', 'unclear'].includes(decision.intent)) return decision;
    try {
      const review = await this.reviewModel.withStructuredOutput(reviewSchema).invoke([
        { role: 'system', content: '你是独立回复审查员。根据用户当前诉求、最近对话和能力清单检查候选回复：禁止编造实时事实、保证准时或绝对安全、声称已接人工；焦急或人身安全场景不能调侃或鼓励冒险。若只是重复历史建议且未推进本轮对话，advances 为 false。仅输出结构化审查结果。' },
        { role: 'user', content: JSON.stringify({ userInput: input.text, history: input.history, capabilities: input.capabilities, candidate: decision.reply, emotion: decision.emotion, risk: decision.risk }) },
      ]);
      return applyReview(decision, reviewSchema.parse(review));
    } catch {
      return applyReview(decision, null);
    }
  }
}
