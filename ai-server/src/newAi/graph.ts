import { StateGraph, START, END, MemorySaver } from '@langchain/langgraph';
import type { CompiledStateGraph } from '@langchain/langgraph';
import { CSState } from './state.js';
import type { CSStateType } from './state.js';
import { CONFIG } from './config.js';
import { preRoute, classify, orderAgent, awaitClarification, generalAnswer, generalAwaitOrder, greeting, nonBusiness, ambiguous, handoff, resumeDeferred } from './nodes.js';

function intentRoute(state: CSStateType): string {
  const confidence = state.activeConfidence ?? 0;
  switch (state.activeIntent) {
    case 'system_control': return 'handoff';
    case 'business_specific': return confidence >= CONFIG.thresholds.businessSpecific ? 'order_agent' : 'ambiguous';
    case 'business_general': return confidence >= CONFIG.thresholds.businessGeneral ? 'general_answer' : 'ambiguous';
    case 'greeting': return confidence >= CONFIG.thresholds.greeting ? 'greeting' : 'ambiguous';
    case 'non_business': return confidence >= CONFIG.thresholds.nonBusiness ? 'non_business' : 'ambiguous';
    default: return 'ambiguous';
  }
}

const intentEdges = { order_agent: 'order_agent', general_answer: 'general_answer', greeting: 'greeting', non_business: 'non_business', ambiguous: 'ambiguous', handoff: 'handoff' } as const;

const builder = new StateGraph(CSState)
  .addNode('pre_route', preRoute)
  .addNode('classify', classify)
  .addNode('order_agent', orderAgent)
  .addNode('await_clarification', awaitClarification)
  .addNode('general_answer', generalAnswer)
  .addNode('general_await_order', generalAwaitOrder)
  .addNode('greeting', greeting)
  .addNode('non_business', nonBusiness)
  .addNode('ambiguous', ambiguous)
  .addNode('handoff', handoff)
  .addNode('resume_deferred', () => ({}))
  .addNode('next_intent', resumeDeferred)
  .addEdge(START, 'pre_route')
  .addConditionalEdges('pre_route', (s) => s.activeIntent === 'system_control' ? 'handoff' : 'classify', { handoff: 'handoff', classify: 'classify' })
  .addConditionalEdges('classify', intentRoute, intentEdges)
  .addConditionalEdges('order_agent', (s) => s.activeIntent === 'system_control' ? 'handoff' : s.clarificationQuestion ? 'await_clarification' : 'resume_deferred', { handoff: 'handoff', await_clarification: 'await_clarification', resume_deferred: 'resume_deferred' })
  .addConditionalEdges('await_clarification', (s) => s.activeIntent === 'system_control' ? 'handoff' : s.clarificationQuestion ? 'await_clarification' : s.nextStep ?? 'classify', { handoff: 'handoff', await_clarification: 'await_clarification', classify: 'classify', order_agent: 'order_agent' })
  .addEdge('general_answer', 'general_await_order')
  .addConditionalEdges('general_await_order', (s) => s.orderId ? 'resume_deferred' : s.nextStep ?? 'classify', { resume_deferred: 'resume_deferred', order_agent: 'order_agent', classify: 'classify' })
  .addEdge('greeting', 'resume_deferred')
  .addEdge('non_business', 'resume_deferred')
  .addConditionalEdges('ambiguous', (s) => s.activeIntent === 'system_control' ? 'handoff' : 'resume_deferred', { handoff: 'handoff', resume_deferred: 'resume_deferred' })
  .addConditionalEdges('resume_deferred', (s) => s.intentCursor < s.deferredIntents.length ? 'next' : 'done', { next: 'next_intent', done: END })
  .addConditionalEdges('next_intent', intentRoute, intentEdges)
  .addEdge('handoff', END);

type GraphDefinition = typeof CSState;
export const graph: CompiledStateGraph<CSStateType, typeof CSState.Update, string, GraphDefinition, GraphDefinition> = builder.compile({ checkpointer: new MemorySaver() });
