import type { ChatCompletionTool } from 'openai/resources'
// import { OpenAI } from 'openai/client.js';
import { OpenAI } from "openai";
import { z } from 'zod';
import path from "node:path";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";

const SYSTEM_PROMPT = `你是一个可以调用工具来完成任务的智能助手。当需要获取实时信息、执行计算或调用外部能力时，请使用提供的工具。工具调用完成后，根据工具返回结果继续回答用户问题。如果不需要工具，直接回答即可。`;

// export const tools:ChatCompletionTool[] = [
//     {
//         type: "function",
//         function: {
//             name: "get_weather",
//             description: "查询指定城市的实时天气",
//             parameters: {
//                     type: "object",
//                     properties: {
//                     city: { type: "string", description: "城市名，如 北京" }
//                 },
//                 required: ["city"]
//             }
//         }
//     }
// ]


// export const executeTool = async (name:string, args: string):Promise<string> => {
//     const params = JSON.parse(args);
//     switch (name) {
//         case "get_weather":
//         // 在这里调用真实的天气 API
//         return JSON.stringify({ city: params.city, weather: "晴", temp: 25 });
//         default:
//         throw new Error(`未知工具: ${name}`);
//     }
// }

const getWeatherArgs = z.object({
    city: z.string().min(1, '城市名不能为空').describe('城市名，如 北京')
})

const getOrderArgs = z.object({
    orderId: z.string().min(1, '订单号不能为空').describe('订单号，如 ORD-001')
})

const readFileArgs = z.object({
    path: z.string().min(1, '文件路径不能为空').describe('相对于工作目录的路径'),
    start: z.number().int().min(1).optional().describe('起始行，从 1 开始'),
    end:  z.number().int().min(1).optional().describe('结束行，含'),
})

export const writeFileArgs = z.object({
  path: z.string().min(1, '文件路径不能为空').describe("相对于工作目录的路径"),
  content: z.string().describe("要写入文件的内容"),
});

export const runCommandArgs = z.object({
  command: z.string().min(1).describe("完整命令行，例如 git status"),
});

export const tools: ChatCompletionTool[] = [
    {
        type: "function",
        function: {
            name: "get_weather",
            description: "查询指定城市的实时天气",
            parameters: z.toJSONSchema(getWeatherArgs),
        },
    },
    {
        type: "function",
        function: {
            name: "get_order",
            description: "根据订单号查询模拟订单信息",
            parameters: z.toJSONSchema(getOrderArgs),
        },
    },
    {
        type: "function",
        function: {
        name: "read_file",
        description: "读取工作目录内的文本文件，返回内容。大文件请指定行范围。",
        parameters: z.toJSONSchema(readFileArgs),
        },
    },
    {
        type: "function",
        function: {
        name: "write_file",
        description: "把内容写入工作目录内的文件。会覆盖原文件。",
        parameters: z.toJSONSchema(writeFileArgs),
        },
    },
    {
        type: "function",
        function: {
        name: "run_command",
        description: "在工作目录内执行一条命令，返回标准输出和标准错误。超时 60 秒。",
        parameters: z.toJSONSchema(runCommandArgs),
        },
    },
]




const ROOT = path.resolve(process.env.WORKSPACE || process.cwd());

function safeResolve(relPath: string): string {
  const abs = path.resolve(ROOT, relPath);
  const rel = path.relative(ROOT, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`路径越界，拒绝访问: ${relPath}`);
  }
  return abs;
}

export async function readFile(relPath: string, start?: number, end?: number) {
  const abs = safeResolve(relPath);
  console.log('abs==========', abs, start, end);
  const stat = await fs.stat(abs);
  if (stat.size > 2 * 1024 * 1024) {
    throw new Error("文件超过 2MB，请指定行范围或使用其他方式");
  }
  const raw = await fs.readFile(abs, "utf8");
  console.log(raw);
  if (!start && !end) return raw;

  const lines = raw.split("\n");
  const s = Math.max(1, start ?? 1);
  const e = Math.min(lines.length, end ?? lines.length);
  console.log("lines==========", lines)
  return lines.slice(s - 1, e).map((l, i) => `${s + i}\t${l}`).join("\n");
}

export async function writeFile(relPath: string, content: string) {
  const abs = safeResolve(relPath);
  const dir = path.dirname(abs);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(abs, content, "utf8");
  return `已写入 ${relPath}，共 ${content.length} 字符`;
}

const ALLOW = [/^git\s/, /^ls\b/, /^cat\b/, /^grep\b/, /^rg\b/, /^npm\s+(test|run\s+\w+)/];

export function runCommand(command: string, timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!ALLOW.some((re) => re.test(command.trim()))) {
      return reject(new Error(`命令不在白名单内: ${command}`));
    }

    const child = spawn(command, {
      cwd: ROOT,
      shell: true,
      env: { ...process.env, GIT_PAGER: "cat" }
    });

    let stdout = "";
    let stderr = "";
    let done = false;

    const timer = setTimeout(() => {
      if (!done) {
        child.kill("SIGKILL");
        reject(new Error(`命令超时（${timeoutMs}ms）: ${command}`));
      }
    }, timeoutMs);

    child.stdout.on("data", (d) => { stdout += d.toString("utf8"); });
    child.stderr.on("data", (d) => { stderr += d.toString("utf8"); });

    child.on("close", (code) => {
      done = true;
      clearTimeout(timer);
      const out = `退出码: ${code}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`;
      resolve(out.slice(0, 10000));
    });

    child.on("error", (err) => {
      done = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

export const executeTool = async (
  name: string,
  args: string,
): Promise<string> => {
  switch (name) {
    case "get_weather": {
      const params = getWeatherArgs.parse(JSON.parse(args));

      // params.city 在这里是经过验证的 string
      return JSON.stringify({
        city: params.city,
        weather: "晴",
        temp: 25,
      });
    }

    case "get_order": {
      const { orderId } = getOrderArgs.parse(JSON.parse(args));
      if (orderId !== "ORD-001") {
        return JSON.stringify({ orderId, found: false, message: "未找到订单" });
      }
      return JSON.stringify({
        orderId,
        found: true,
        product: "无线鼠标",
        amount: 99,
        status: "已发货",
      });
    }

    case "read_file": {
      const { path: filePath, start, end } = readFileArgs.parse(JSON.parse(args));
      if (start !== undefined && end !== undefined && start > end) {
        throw new Error("起始行不能大于结束行");
      }
      return await readFile(filePath, start, end);
    }

    case "write_file": {
      const { path: filePath, content } = writeFileArgs.parse(JSON.parse(args));
      return await writeFile(filePath, content);
    }

    case "run_command": {
      const { command } = runCommandArgs.parse(JSON.parse(args));
      return await runCommand(command);
    }

    default:
      throw new Error(`未知工具: ${name}`);
  }
};



const client = new OpenAI({
    apiKey: 'sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw',
    baseURL: 'https://api.siliconflow.cn/v1',
    timeout: 120000,
    dangerouslyAllowBrowser: false,
})

const MODEL = 'zai-org/GLM-5.3-Flash';


type AgentEvent = 
    | { type: 'content'; content: string }
    | { type: 'tool_call', name: string, args: string }

// export const runAgent = async (task: string) => {
export async function* runAgent(task: string): AsyncGenerator<AgentEvent, void, unknown> {
    const messages:any[] = [
        {role:'system', content: SYSTEM_PROMPT},
        {role:'user', content: task}
    ]

    for(let round=0; round<3; round++) {
        const stream = await client.chat.completions.create({
            model: MODEL,
            messages,
            tools,
            stream: true,
            tool_choice: 'auto',
        })

        let content:string = '';
        const callMap = new Map<number, {id:string, name: string, args: string}>();

        for await (const chunk of stream) {
            const delta = chunk.choices[0]?.delta;
            if(!delta) continue;

            if(delta.content) {
                content += delta.content;
                // process.stdout.write(delta.content);
                yield { type: 'content', content: delta.content };
            }

            if(delta.tool_calls){
                for(const tc of delta.tool_calls){
                    const idx = tc.index ?? 0;
                    if(!callMap.has(idx)){
                        callMap.set(idx, { id: "", name: "", args: "" })
                    }
                    const slot = callMap.get(idx)!;
                    if (tc.id) slot.id = tc.id;
                    if (tc.function?.name) slot.name = tc.function.name;
                    if (tc.function?.arguments) slot.args += tc.function.arguments;
                }
            }
        }

        // if(callMap.size === 0) return content;
        if(callMap.size === 0) return;

        const calls = [...callMap.entries()].sort(([a], [b]) => a-b).map(([,v]) => v);

        messages.push({
            role: 'assistant',
            content: content || null,
            tool_calls:calls.map((v) => ({
                id: v.id,
                type: 'function',
                function: { name: v.name, arguments: v.args }
            }))
        })

        for (const [_, call] of callMap) {
            yield { type: 'tool_call', name: call.name, args: call.args };
            let result: string;

            try {
                result = await executeTool(call.name, call.args);
            } catch (err: any) {
                // 关键：错误也要回传给模型，让它自己修正
                result = `工具执行失败: ${err instanceof Error ? err.message : String(err)}`;
            }
            messages.push({
                role: "tool",
                tool_call_id: call.id,
                content: result.slice(0, 8000) // 截断，防止上下文爆炸
            });
        }
        // console.log('本轮工具调用:', calls);
        // console.log("messages=========", messages)
    }
    // throw new Error("超过最大轮数，任务可能陷入循环");
     yield { type: "content", content: "\n[提示] 任务轮次耗尽，以下为当前已获得的内容。" };
     return;
}

(async () => {
    // const answer = await runAgent("北京今天天气怎么样？顺便看下订单ORD-001是什么状态？");
    // console.log("\n最终回答：", answer);

    // let fullText = '';

    // for await (const event of runAgent("北京今天天气怎么样？顺便看下订单ORD-001是什么状态？")) {
    //     if (event.type === "content") {
    //         process.stdout.write(event?.content); // 打字机效果
    //         fullText += event.content;           // 同时累积完整文本
    //     } else if (event.type === "tool_call") {
    //         console.log(`\n[调用工具] ${event.name}(${event.args})`);
    //     }
    // }
    // console.log("\n\n完整回答：", fullText);


    let fullText = '';

    for await (const event of runAgent("查看文件test/aitest.js下的内容是什么？")) {
        if (event.type === "content") {
            process.stdout.write(event?.content); // 打字机效果
            fullText += event.content;           // 同时累积完整文本
        } else if (event.type === "tool_call") {
            console.log(`\n[调用工具] ${event.name}(${event.args})`);
        }
    }
    console.log("\n\n完整回答：", fullText);
})()




