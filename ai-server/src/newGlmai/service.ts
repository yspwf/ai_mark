import { randomUUID } from 'node:crypto';
import { CAPABILITIES } from './capabilities.js';
import type { Decision, Interpreter, Message, OrderRepository, OrderResult, PendingOrder, SessionState, TurnResult, TurnDiagnostic } from './types.js';

const VALID_INTENTS = new Set(['order_lookup', 'provide_order_id', 'order_help', 'order_count', 'order_list', 'recent_order', 'last_queried_order', 'general', 'change_topic', 'cancel', 'handoff', 'continue_order', 'unsupported', 'unclear']);
const MAX_HISTORY = 30;
const MAX_CONSECUTIVE_UNCLEAR = 3;

/** 单进程演示存储；接入服务前需换成有权限控制和并发保护的持久化存储。 */
export class CustomerService {
  private readonly sessions = new Map<string, SessionState>();
  private readonly locks = new Map<string, Promise<void>>();

  constructor(private readonly interpreter: Interpreter, private readonly orders: OrderRepository, private readonly diagnostics?: (event: TurnDiagnostic) => void) {
    if (CAPABILITIES.accountOrderCount || CAPABILITIES.accountOrderList || CAPABILITIES.recentPurchasedOrder ||
        CAPABILITIES.liveWeather || CAPABILITIES.deliveryReschedule || CAPABILITIES.courierContact || CAPABILITIES.humanHandoff) {
      throw new Error('能力清单包含尚未实现的工具，请先接入对应能力');
    }
  }

  async turn(sessionId: string, principalId: string, text: string): Promise<TurnResult> {
    if (!sessionId.trim() || !principalId.trim() || !text.trim()) throw new Error('sessionId、认证用户和消息不能为空');
    const previous = this.locks.get(sessionId) ?? Promise.resolve();
    let release!: () => void;
    const lock = new Promise<void>(resolve => { release = resolve; });
    this.locks.set(sessionId, lock);
    await previous;
    try {
      const existing = this.sessions.get(sessionId);
      if (existing && existing.principalId !== principalId) throw new Error('无权访问此会话');
      const session: SessionState = existing ?? { principalId, pendingOrder: 'none', consecutiveUnclear: 0, messages: [] };
      const turnId = randomUUID();
      const startedAt = Date.now();
      const record = (result: TurnResult, outcome: TurnDiagnostic['outcome'], decision?: Decision): TurnResult => {
        try {
          this.diagnostics?.({ turnId, intent: decision?.intent, emotion: decision?.emotion, risk: decision?.risk,
            reviewStatus: decision?.reviewStatus, consecutiveUnclear: this.sessions.get(sessionId)?.consecutiveUnclear ?? 0,
            pendingOrder: result.pendingOrder, outcome, elapsedMs: Date.now() - startedAt });
        } catch { /* 诊断失败不改变业务结果 */ }
        return result;
      };
      let decision: Decision;
      try {
        decision = await this.interpreter.interpret({ text, pendingOrder: session.pendingOrder, history: session.messages.slice(-MAX_HISTORY), capabilities: CAPABILITIES });
        if (!decision || !VALID_INTENTS.has(decision.intent) || typeof decision.reply !== 'string') throw new Error('invalid decision');
      } catch {
        return record(this.commit(sessionId, session, text, '抱歉，服务暂时不可用，请稍后重试。', session.pendingOrder), 'model_unavailable');
      }
      // 没有待查询任务时，孤立数字不能作为创建订单查询任务的依据。
      if (session.pendingOrder === 'none' && /^\d+$/.test(text.trim()) &&
          ['order_lookup', 'provide_order_id', 'continue_order'].includes(decision.intent)) {
        decision = { intent: 'unclear', reply: '请问这串数字是订单号吗？您希望我帮您做什么？' };
      }
      if (decision.intent === 'unclear') {
        const count = Math.min(session.consecutiveUnclear + 1, MAX_CONSECUTIVE_UNCLEAR + 1);
        if (count > MAX_CONSECUTIVE_UNCLEAR && session.consecutiveUnclear <= MAX_CONSECUTIVE_UNCLEAR) {
          const reply = session.pendingOrder === 'none'
            ? '抱歉，我暂时没理解您的意思。您可以通过平台的人工客服渠道联系工作人员。'
            : '抱歉，我暂时没理解您的意思。您可以通过平台的人工客服渠道联系工作人员；之前的订单查询会保留，稍后仍可继续。';
          return record(this.commit(sessionId, { ...session, consecutiveUnclear: count }, text, reply,
            session.pendingOrder, undefined, true), 'completed', decision);
        }
        const answer = decision.reply.trim() || '抱歉，我暂时没理解您的意思，能否再说明一下？';
        const lastReply = session.messages.at(-1);
        const reply = lastReply?.role === 'assistant' && lastReply.content === answer
          ? '我还没有理解您的需求，您可以换个说法，或告诉我想解决什么问题。'
          : answer;
        return record(this.commit(sessionId, { ...session, consecutiveUnclear: count }, text, reply, session.pendingOrder), 'completed', decision);
      }
      return record(await this.handle(sessionId, { ...session, consecutiveUnclear: 0 }, text, decision), 'completed', decision);
    } finally {
      release();
      if (this.locks.get(sessionId) === lock) this.locks.delete(sessionId);
    }
  }

  private async handle(sessionId: string, session: SessionState, text: string, decision: Decision): Promise<TurnResult> {
    const { intent } = decision;
    const ids = [...new Set(text.match(/(?<![A-Za-z0-9])ORD-\d{6}(?![A-Za-z0-9])/g) ?? [])];
    const active = session.pendingOrder !== 'none';
    if (intent === 'handoff') return this.commit(sessionId, session, text, '目前尚未接入人工客服，请通过平台的人工客服渠道联系工作人员。', 'none');
    if (intent === 'cancel') return this.commit(sessionId, session, text, active ? '好的，已取消本次订单查询。' : '好的，请问还有什么可以帮您？', 'none');
    if (intent === 'order_help') return this.commit(sessionId, session, text, '您可以在购物平台的“我的订单”或下单短信中查找订单号。找到后发给我即可。', active ? 'awaiting_order_id' : 'none');
    if (intent === 'order_count') return this.commit(sessionId, session, text, '我目前无法查看或统计您账号下的订单数量，您可以在购物平台的订单列表中查看。', active ? 'paused' : 'none');
    if (intent === 'order_list') return this.commit(sessionId, session, text, '我目前无法查看您账号下的订单列表，您可以在购物平台的“我的订单”中查看。', active ? 'paused' : 'none');
    if (intent === 'recent_order') return this.commit(sessionId, session, text, '您是想了解本次对话中上次查询的订单，还是账号最近购买的订单？我目前无法查询账号的最近订单。', active ? 'paused' : 'none');
    if (intent === 'last_queried_order') {
      const last = session.lastQueriedOrder;
      const reply = last
        ? `${last.source === 'mock' ? '【模拟查询】' : ''}本次对话上次查到的订单是 ${last.order.id}，当时的状态是${last.order.status}；如需最新状态，请提供订单号重新查询。`
        : '本次对话还没有成功查询过订单。我也无法查看您账号最近购买的订单。';
      return this.commit(sessionId, session, text, reply, active ? 'paused' : 'none');
    }
    if (intent === 'order_lookup' || (active && (intent === 'provide_order_id' || intent === 'continue_order'))) {
      if (ids.length > 1) return this.commit(sessionId, session, text, '请告诉我要查询的一个订单号。', 'awaiting_order_id');
      if (ids.length === 0) return this.commit(sessionId, session, text, '请提供要查询的订单号，例如 ORD-123456。', 'awaiting_order_id');
      let result: OrderResult;
      try { result = await this.orders.find(session.principalId, ids[0]!); }
      catch { result = { kind: 'unavailable' }; }
      if (result.kind === 'found' && (result.order.id !== ids[0] || result.source !== CAPABILITIES.orderLookup)) result = { kind: 'unavailable' };
      const reply = result.kind === 'found'
        ? `${result.source === 'mock' ? '【模拟查询】' : ''}订单 ${result.order.id}：${result.order.status}；物流信息：${result.order.logistics}；${result.order.eta}。`
        : result.kind === 'not_found' ? '未找到该订单，请核对订单号。'
        : result.kind === 'forbidden' ? '当前账号无权查看该订单，请确认已登录正确账号。'
        : '订单查询暂时不可用，请稍后重试。';
      const updated = result.kind === 'found' ? { ...session, lastQueriedOrder: { order: { ...result.order }, source: result.source } } : session;
      return this.commit(sessionId, updated, text, reply, result.kind === 'found' ? 'none' : 'awaiting_order_id', result);
    }
    if (intent === 'provide_order_id' || intent === 'continue_order') return this.commit(sessionId, session, text, '您想查询哪个订单？请提供订单号。', 'awaiting_order_id');
    const pending: PendingOrder = active ? 'paused' : 'none';
    const answer = decision.reply.trim() || '这个问题我暂时无法确认，请通过平台客服渠道咨询。';
    return this.commit(sessionId, session, text, answer, pending);
  }

  private commit(id: string, session: SessionState, input: string, reply: string, pendingOrder: PendingOrder, orderResult?: OrderResult, suggestedHandoff?: true): TurnResult {
    const messages: Message[] = [...session.messages, { role: 'user', content: input }, { role: 'assistant', content: reply }];
    this.sessions.set(id, { ...session, pendingOrder, messages: messages.slice(-MAX_HISTORY) });
    return { reply, pendingOrder, ...(orderResult ? { orderResult } : {}), ...(suggestedHandoff ? { suggestedHandoff } : {}) };
  }
}
