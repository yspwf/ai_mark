import { CustomerService } from './service.js';
import { LlmInterpreter } from './interpreter.js';
import { MockOrderRepository } from './orders.js';
import type { TurnDiagnostic } from './types.js';

export { CustomerService } from './service.js';
export { MockOrderRepository } from './orders.js';
export { LlmInterpreter } from './interpreter.js';
export type { Decision, Interpreter, Order, OrderRepository, OrderResult, PendingOrder, SessionState, TurnResult } from './types.js';

/** 本地演示工厂；调用者必须提供可信用户身份，默认仓库仅包含模拟订单。 */
export function createDemoService(apiKey: string, diagnostics?: (event: TurnDiagnostic) => void): CustomerService {
  return new CustomerService(new LlmInterpreter(apiKey), new MockOrderRepository(), diagnostics);
}
