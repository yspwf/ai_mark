import { HumanMessage } from '@langchain/core/messages';
import { Command } from '@langchain/langgraph';
import { graph } from './graph.js';
import type { CSStateType } from './state.js';

export function invokeTurn(input: string, config: { configurable: { thread_id: string } }, interrupted: boolean): Promise<CSStateType> {
  return interrupted
    ? graph.invoke(new Command({ resume: input }), config)
    : graph.invoke({ messages: [new HumanMessage(input)] }, config);
}
