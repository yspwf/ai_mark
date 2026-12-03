import { Injectable, type OnModuleInit } from '@nestjs/common';
import { OpenAI } from 'openai/client.js';
import type { AgentEvent, RunAgentOptions } from './type';
// import { executeTool } from '../../test/aiTool';
import { tools } from './tool';
import { executeTool } from './executor';

const SYSTEM_PROMPT = '你是一个可以调用工具完成任务的智能助手。需要实时信息或外部能力时调用工具，否则直接回答。';

type Msg = OpenAI.Chat.Completions.ChatCompletionMessageParam;


function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }

  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }

  return value;
}

function getCallsSignature(
  calls: Array<{ name: string; args: string }>,
): string {
  const normalized = calls.map(({ name, args }) => {
    try {
      return { name, args: canonicalize(JSON.parse(args)) };
    } catch {
      // 非法 JSON 保留原文，让执行器返回错误供模型修正
      return { name, args };
    }
  });

  return JSON.stringify(normalized);
}


@Injectable()
export class AiService implements OnModuleInit {

    // private modelInfo: { name: string; loadedAt: number } | null = null;

    // private readonly model:string = 'zai-org/GLM-5.3-Flash';
    private openai:OpenAI;



    async onModuleInit():Promise<void> {
        console.log('AI Service initialized');
        // this.modelInfo = { name: 'GLM-5.3-Flash', loadedAt: Date.now() };
        this.openai = new OpenAI({
            apiKey: 'sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw',
            baseURL: 'https://api.siliconflow.cn/v1',
            timeout: 120000,
            dangerouslyAllowBrowser: false,
        });
    }

    async *runAgent(task: string = 'Hello, how can you assist me today?', options: RunAgentOptions = {}): AsyncGenerator<AgentEvent, void, void> {
        const ctrl = new AbortController();

        const startTime = performance.now();
        const {
            maxTokens = 4096,
            maxTotalTokens = 200_000,
            maxDurationMs = 5 * 60_000,
            maxRepeatRounds = 2,
            model = 'zai-org/GLM-5.3-Flash',
            maxRounds = 10
        } = options;

        const timeoutSignal = AbortSignal.timeout(maxDurationMs);
        const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

        const messages: Msg[] = [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: task },
        ];


        // let round = 0;
        // let repeatCount = 0;
        // let previousSignature: string | undefined;
        // const aborted = ():AgentEvent => ({ type: 'error', code: 'ABORTED' as const, message: '请求取消', retryable: false });

        let round = 0;
        let repeatCount = 0;
        let previousSignature: string | undefined;
        let totalTokens = 0;

        const aborted = (): AgentEvent => {
            if (options.signal?.aborted) {
                return {
                    type: 'error',
                    code: 'ABORTED',
                    message: '请求已取消',
                    retryable: false,
                };
            }

            return {
                type: 'error',
                code: 'TIME_LIMIT',
                message: '超过任务时长上限',
                retryable: false,
            };
        };

        try {
            while (true) {
                if (signal.aborted) return yield aborted();

                if(performance.now() - startTime > maxDurationMs) {
                    return yield { type: 'error', code: 'TIME_LIMIT', message: '超过时长上限', retryable: false };
                }

                // 每轮开始
                if (round >= maxRounds) {
                    yield {
                        type: "error",
                        code: "ROUND_LIMIT",
                        message: "超过最大任务轮数",
                        retryable: false,
                    };
                    return;
                }

                round++;
                // if(round > maxRepeatRounds) {
                //     return yield { type: 'error', code: 'REPEAT_LOOP', message: '连续重复调用相同工具，任务已停止', retryable: false };
                // }

                yield { type: 'start', round };

                let stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk> | null = null;

                try {
                    stream = await this.openai.chat.completions.create({
                        model,
                        messages,
                        tools,
                        tool_choice: 'auto',
                        max_tokens: maxTokens,   // 最大生成长度
                        stream: true,
                        stream_options: { include_usage: true },
                        top_p: 1,
                        frequency_penalty: 0,  // 减少重复
                        presence_penalty: 0,   // 减少跑题
                        temperature: 0.7,      // 0=严谨 1=平衡 2=天马行空
                    },
                    { signal }
                    );
                } catch (error) {
                    if (signal.aborted) return yield aborted();
                    const message = error instanceof Error ? error.message : String(error);
                    return yield { type: 'error', code: 'UPSTREAM_ERROR', message: `调用模型失败：${message}`, retryable: true };
                }

                // ── 流式消费 + 聚合 tool_calls 碎片 ──
                let roundContent = '';
                let finishReason: string | null = null;
                let roundTokens: number | undefined;

                // const callMap = new Map<number, { id: number; name: string; args: string }>();
                const callMap = new Map<number, {id: string, name: string, args: string}>();


                try {
                    for await (const chunk of stream) {
                        if (signal.aborted) return yield aborted();

                        if (chunk.usage) {
                            roundTokens = chunk.usage.total_tokens;
                        }

                        const choice = chunk.choices[0];
                        if(!choice) continue;

                        if (choice.delta?.content) {
                            roundContent += choice.delta.content;
                            yield { type: 'content', content: choice.delta.content };
                        }

                        if (choice.delta?.tool_calls) {
                            for (const tcall of choice.delta.tool_calls) {
                                const idx = tcall.index ?? 0;
                                if(!callMap.has(idx)){
                                    callMap.set(idx, { id: "", name: "", args: "" })
                                }

                                const slot = callMap.get(idx)!;
                                  // id / name 只出现一次；name 用 = 不用 +=，避免兼容服务重发导致拼接
                                if(tcall.id) slot.id = tcall.id;
                                if(tcall.function?.name) slot.name = tcall.function.name;
                                 // arguments 是碎片，需要累加
                                if(tcall.function?.arguments) slot.args += tcall.function.arguments;
                            }
                        }

                        if (choice.finish_reason) finishReason = choice.finish_reason;
                    }
                }catch (error) {
                    const isAbortError = signal.aborted || (error instanceof Error && error.name === 'AbortError') || (error instanceof OpenAI.APIUserAbortError);
                    if (isAbortError) return yield aborted();
                    const message = error instanceof Error ? error.message : String(error);
                    return yield { type: 'error', code: 'UPSTREAM_ERROR', message: `流式消费失败：${message}`, retryable: true };
                }


                if (roundTokens === undefined) {
                    return yield {
                        type: 'error',
                        code: 'TOKEN_BUDGET',
                        message: '服务未返回 token 用量，无法核实累计预算',
                        retryable: false,
                    };
                }
                totalTokens += roundTokens;

                if (totalTokens >= maxTotalTokens) {
                    return yield {
                        type: 'error',
                        code: 'TOKEN_BUDGET',
                        message: '超过累计 token 上限',
                        retryable: false,
                    };
                }

                // if (finishReason === 'length')  return yield { type: 'error', code: 'TOKEN_BUDGET', message: '超过 token 上限', retryable: false };
                // if (finishReason === 'stop' || finishReason === 'null' || finishReason !== 'tool_calls') return yield { type: 'done', content: roundContent, rounds: round, durationMs: performance.now() - startTime };
                // if(callMap.size === 0) return;

                if (finishReason === 'length') {
                    return yield {
                        type: 'error',
                        code: 'TRUNCATED',
                        message: '模型输出因长度限制被截断',
                        retryable: false,
                    };
                }

                if (finishReason === 'stop') {
                    if (callMap.size > 0) {
                        return yield {
                        type: 'error',
                        code: 'UPSTREAM_ERROR',
                        message: '模型返回了工具调用，但结束状态为 stop',
                        retryable: false,
                        };
                    }

                    return yield {
                        type: 'done',
                        content: roundContent,
                        rounds: round,
                        durationMs: performance.now() - startTime,
                    };
                }

                if (finishReason !== 'tool_calls' || callMap.size === 0) {
                    return yield {
                        type: 'error',
                        code: 'UPSTREAM_ERROR',
                        message: `异常的流结束状态: ${String(finishReason)}`,
                        retryable: false,
                    };
                }

                 // ── 聚合结果，按 index 排序 ──
                const calls = [...callMap.entries()]
                    .sort(([a], [b]) => a - b)
                    .map(([, v]) => v);

                const ids = new Set<string>();

                for (const call of calls) {
                    if (!call.id || !call.name || ids.has(call.id)) {
                        return yield {
                        type: 'error',
                        code: 'UPSTREAM_ERROR',
                        message: '模型返回的工具调用缺少 id、名称，或 id 重复',
                        retryable: false,
                        };
                    }

                    ids.add(call.id);
                }

                const signature = getCallsSignature(calls);
                repeatCount = signature === previousSignature ? repeatCount + 1 : 1;
                previousSignature = signature;

                if (repeatCount > maxRepeatRounds) {
                    return yield {
                        type: 'error',
                        code: 'REPEAT_LOOP',
                        message: '连续重复调用相同工具，任务已停止',
                        retryable: false,
                    };
                }

                // 所有调用参数必须是合法 JSON
                // const parsedInputs: unknown[] = [];
                // for (const c of calls) {
                //     try {
                //         parsedInputs.push(c.args ? JSON.parse(c.args) : {});
                //     } catch {
                //         return yield {
                //             type: 'error',
                //             code: 'INTERNAL_ERROR',
                //             message: `工具 ${c.name} 参数不是合法 JSON: ${c.args.slice(0, 200)}`,
                //             retryable: false,
                //         };
                //     }
                // }

                messages.push({
                    role: 'assistant',
                    content: roundContent || null,
                    tool_calls: calls.map((call) => ({
                        id: call.id,
                        type: 'function',
                        function: { name: call.name, arguments: call.args}
                    }))
                })


                for (const [_, call] of callMap) {
                    yield { type: 'tool_call', name: call.name, args: call.args };
                    if (signal?.aborted) return yield aborted();

                    // let result: string;
                    let result:{ ok: boolean; content: string };
                    try {
                        // result = await executeTool(call.name, call.args);
                        result = await executeTool(call.name, call.args, {
                            signal,
                            timeoutMs: 3_000,
                        });
                        if (signal.aborted) return yield aborted();
                    } catch (err: any) {
                        // result = `工具执行失败: ${err instanceof Error ? err.message : String(err)}`;
                         result = {
                            ok: false,
                            content: `工具执行失败: ${
                            err instanceof Error ? err.message : String(err)
                            }`,
                        };
                    }
                    messages.push({
                        role: "tool",
                        tool_call_id: call.id,
                        content: result?.content && result?.content.slice(0, 8000) // 截断，防止上下文爆炸
                    });
                }

            }
            // ── 回到 while(true) 顶部 ──
        }catch (error) {
            yield { type: 'error', code: 'INTERNAL_ERROR', message: `内部错误：${error instanceof Error ? error.message : String(error)}`, retryable: false };
        } 
    }
}