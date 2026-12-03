import type { CompletionUsage } from 'openai/resources';

export type AgentEvent = {
    type: 'start';
    round: number;
} | {
    type: 'content';
    content: string 
} | { 
    type: 'tool_call';
    name: string; 
    args: string 
} | { 
    type: 'tool_result'; 
    id: string; 
    name: string; 
    ok: boolean; 
    content: string 
} | {
    type: 'error';
    code: AgentErrorCode;
    message?: string;
    retryable?: boolean;
} | {
    type: 'done';
    content?: string;
    usage?: CompletionUsage;
    rounds: number;
    durationMs: number;
};


export interface RunAgentOptions {
    signal?: AbortSignal;
    maxTokens?: number;              // 单次请求 max_tokens
    maxTotalTokens?: number;         // 整轮对话累计 token 上限
    maxDurationMs?: number;          // 整轮对话时长上限
    maxRepeatRounds?: number;        // 连续"相同工具调用"轮数上限
    model?: string;                   // 模型名称
    maxRounds?: number;             // 最大模型请求轮数
}


export type AgentErrorCode =
  | 'ABORTED'
  | 'TIME_LIMIT'
  | 'TOKEN_BUDGET'
  | 'REPEAT_LOOP'
  | 'TRUNCATED'
  | 'UPSTREAM_ERROR'
  | 'INTERNAL_ERROR'
  | 'ROUND_LIMIT';