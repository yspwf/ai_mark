export type Intent = 'order_lookup' | 'provide_order_id' | 'order_help' | 'order_count' | 'order_list' | 'recent_order' | 'last_queried_order' | 'general' | 'change_topic' | 'cancel' | 'handoff' | 'continue_order' | 'unsupported' | 'unclear';
export type PendingOrder = 'none' | 'awaiting_order_id' | 'paused';
export interface Message { role: 'user' | 'assistant'; content: string }
export interface SessionState {
  principalId: string;
  pendingOrder: PendingOrder;
  consecutiveUnclear: number;
  lastQueriedOrder?: { order: Order; source: 'mock' | 'live' };
  messages: Message[];
}
export interface Decision {
  intent: Intent;
  reply: string;
  emotion?: 'neutral' | 'upset' | 'urgent';
  risk?: 'normal' | 'physical_safety';
  reviewStatus?: 'accepted' | 'rejected' | 'unavailable';
}
export interface Interpreter {
  interpret(input: { text: string; pendingOrder: PendingOrder; history: Message[]; capabilities: Capabilities }): Promise<Decision>;
}
export interface Order { id: string; status: string; logistics: string; eta: string }
export type OrderResult =
  | { kind: 'found'; order: Order; source: 'mock' | 'live' }
  | { kind: 'not_found' | 'forbidden' | 'unavailable' };
export interface OrderRepository { find(principalId: string, orderId: string): Promise<OrderResult> }
export interface TurnResult { reply: string; pendingOrder: PendingOrder; orderResult?: OrderResult; suggestedHandoff?: true }
export interface TurnDiagnostic {
  turnId: string;
  intent?: Intent;
  emotion?: Decision['emotion'];
  risk?: Decision['risk'];
  reviewStatus?: Decision['reviewStatus'];
  consecutiveUnclear: number;
  pendingOrder: PendingOrder;
  outcome: 'completed' | 'model_unavailable';
  elapsedMs: number;
}
import type { Capabilities } from './capabilities.js';
