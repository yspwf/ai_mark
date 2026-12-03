// import { ChatCompletionTool } from 'openai/resources';
// import { z } from 'zod';
// import fs from 'node:fs/promises';
// import path from 'node:path';
// import { spawn } from "node:child_process";


// const getFileListsSchema = z.object({
//         directoryPath: z.string().describe('目标目录路径，支持相对或绝对路径'),
//     });

// const writeFileContentSchem =  z.object({
//         filePath: z.string().describe('目标文件路径'),
//     });

// const commandSchema = z.object({
//         command: z.string().describe('要执行的命令，如 "pnpm install"'),
//         directoryPath: z.string().optional().describe('命令的工作目录。切目录请用此参数，不要在 command 里写 cd'),
//     }); 


// const list_directory = async ({ directoryPath }: {directoryPath: string}) => {
//     try {
//       const files = await fs.readdir(directoryPath);
//       console.log(`[观察] 扫描目录 "${directoryPath}"，${files.length} 个子项`);
//       return `目录 "${directoryPath}" 内容：\n${files.join('\n')}`;
//     } catch (err) {
//       const message = err instanceof Error ? err.message : String(err);
//       return `列出目录失败：${message}`;
//     }
// }

// const write_file = async ({ filePath, content }:{ filePath:string, content:string }) => {
//     try {
//         const targetDir = path.dirname(filePath);
//         await fs.mkdir(targetDir, { recursive: true });
//         await fs.writeFile(filePath, content, 'utf-8');
//         console.log(`[操作] 写入 "${filePath}", ${content.length} 字节`);
//         return `写入成功：${filePath}`;
//     } catch (err) {
//         const message = err instanceof Error ? err.message : String(err);
//         return `写入文件失败：${message}`;
//     }
// }

// const executeCommand = async ({ command, directoryPath }:{ command:string, directoryPath?:string }) => {
//     const cwd = directoryPath || process.cwd();
//     console.log(`[终端] 执行 "${command}" | 工作目录 ${cwd}`);
//     return new Promise((resolve) => {
//       const child = spawn(command, [], {
//         cwd,
//         stdio: 'inherit',
//         shell: true,
//       });
//       let errMsg = '';
//       child.on('error', (err) => { errMsg = err.message; });
//       child.on('close', (code) => {
//         if (code === 0) {
//           resolve(`命令执行成功：${command}`);
//         } else {
//           resolve(`命令失败，退出码 ${code}，系统异常：${errMsg}`);
//         }
//       });
//     });
// }

// export default {
//     writeFileTool: write_file,
//     readFileTool: list_directory,
//     executeCommandTool: executeCommand,
// } 

// export const tools:ChatCompletionTool[] = [
//     {
//         type:"function",
//         function: {
//             name: 'list_directory',
//             description: '列出指定目录下的文件和子文件夹。需要感知项目结构、确认文件是否存在时调用。',
//             parameters: z.toJSONSchema(getFileListsSchema)
//         }
//     },
//     {
//         type: 'function',
//         function: {
//             name: 'read_file',
//             description: '读取指定文件的纯文本内容。查看代码、分析配置时调用。',
//             parameters: z.toJSONSchema(writeFileContentSchem)
//         }
//     },
//     {
//         type: 'function',
//         function: {
//             name: 'execute_command',
//             description: '在独立子进程中执行系统命令，支持指定工作目录。',
//             parameters: z.toJSONSchema(commandSchema),
//         }
//     }
// ]



import type { ChatCompletionTool } from 'openai/resources';
import { z } from 'zod';
import { promises as fs, realpathSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

// ============ 工作目录（所有文件/命令都限定在此目录） ============
const ROOT = realpathSync(path.resolve(process.env.WORKSPACE || process.cwd()));

/**
 * 路径安全：
 * 1. path.resolve 阻止 ../ 穿越
 * 2. 文件存在时用 realpath 二次校验，阻止符号链接指向外部
 */
function safeResolve(relPath: string): string {
  const abs = path.resolve(ROOT, relPath);
  const rel = path.relative(ROOT, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`路径越界，拒绝访问: ${relPath}`);
  }
  try {
    const real = realpathSync(abs);
    const realRel = path.relative(ROOT, real);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new Error(`符号链接越界，拒绝访问: ${relPath}`);
    }
    return real;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return abs; // 新文件
    throw err;
  }
}

// ============ 工具实现 ============

// async function readFile(relPath: string, start?: number, end?: number): Promise<string> {
//   const abs = safeResolve(relPath);
//   const stat = await fs.stat(abs);
//   if (stat.size > 2 * 1024 * 1024) {
//     throw new Error('文件超过 2MB，请指定行范围');
//   }
//   const raw = await fs.readFile(abs, 'utf8');
//   if (start == null && end == null) return raw;

//   const lines = raw.split('\n');
//   const s = Math.max(1, start ?? 1);
//   const e = Math.min(lines.length, end ?? lines.length);
//   return lines
//     .slice(s - 1, e)
//     .map((l, i) => `${s + i}\t${l}`)
//     .join('\n');
// }

async function readFile(
  relPath: string,
  start?: number,
  end?: number,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();

  const abs = safeResolve(relPath);
  const stat = await fs.stat(abs);

  signal?.throwIfAborted();

  if (stat.size > 2 * 1024 * 1024) {
    throw new Error('文件超过 2MB');
  }

  const raw = await fs.readFile(abs, {
    encoding: 'utf8',
    signal,
  });

  if (start == null && end == null) return raw;

  const lines = raw.split('\n');
  const s = Math.max(1, start ?? 1);
  const e = Math.min(lines.length, end ?? lines.length);

  return lines
    .slice(s - 1, e)
    .map((line, index) => `${s + index}\t${line}`)
    .join('\n');
}

// async function writeFile(relPath: string, content: string): Promise<string> {
//   const abs = safeResolve(relPath);
//   await fs.mkdir(path.dirname(abs), { recursive: true });
//   await fs.writeFile(abs, content, 'utf8');
//   return `已写入 ${relPath}，共 ${content.length} 字符`;
// }

async function writeFile(
  relPath: string,
  content: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();

  const abs = safeResolve(relPath);
  await fs.mkdir(path.dirname(abs), { recursive: true });

  signal?.throwIfAborted();

  await fs.writeFile(abs, content, {
    encoding: 'utf8',
    signal,
  });

  return `已写入 ${relPath}，共 ${content.length} 字符`;
}

const CMD_ALLOWLIST = [
  /^git\s+(status|diff|log|show|branch)\b/,
  /^ls\b/,
  /^cat\b/,
  /^grep\b/,
  /^rg\b/,
  /^npm\s+(test|run\s+\w+)\b/,
];

function runCommand(command: string, timeoutMs = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!CMD_ALLOWLIST.some((re) => re.test(command.trim()))) {
      return reject(new Error(`命令不在白名单: ${command}`));
    }

    const child = spawn(command, {
      cwd: ROOT,
      shell: true,
      env: { ...process.env, GIT_PAGER: 'cat' },
    });

    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new Error(`命令超时（${timeoutMs}ms）: ${command}`));
    }, timeoutMs);

    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(
        `退出码: ${code}\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}`.slice(0, 10_000),
      );
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function getWeather(city: string): Promise<string> {
  // TODO: 接入真实天气 API
  return JSON.stringify({ city, weather: '晴', temp: 25 });
}

async function getOrder(orderId: string): Promise<string> {
  if (orderId !== 'ORD-001') {
    return JSON.stringify({ orderId, found: false, message: '未找到订单' });
  }
  return JSON.stringify({ orderId, found: true, product: '无线鼠标', amount: 99, status: '已发货' });
}

// ============ Zod Schema ============
const getWeatherArgs = z.object({
  city: z.string().min(1, '城市名不能为空').describe('城市名，如 北京'),
});

const getOrderArgs = z.object({
  orderId: z.string().min(1, '订单号不能为空').describe('订单号，如 ORD-001'),
});

const readFileArgs = z
  .object({
    path: z.string().min(1, '文件路径不能为空').describe('相对于工作目录的路径'),
    start: z.number().int().positive().optional().describe('起始行，从 1 开始'),
    end: z.number().int().positive().optional().describe('结束行，含'),
  })
  .refine((a) => a.start == null || a.end == null || a.start <= a.end, {
    message: 'start 必须 ≤ end',
    path: ['end'],
  });

const writeFileArgs = z.object({
  path: z.string().min(1, '文件路径不能为空').describe('相对于工作目录的路径'),
  content: z.string().describe('要写入文件的内容（覆盖原文件）'),
});

const runCommandArgs = z.object({
  command: z.string().min(1).describe('完整命令行，如 git status'),
});

// ============ 工具注册表 ============

export interface ToolDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  schema: S;
  // handler: (args: z.infer<S>) => Promise<string>;
  handler: (args: z.infer<S>, context: { signal: AbortSignal }) => Promise<string>;
}

/** 保留 schema → handler 参数类型推断的 identity helper */
function defineTool<S extends z.ZodTypeAny>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

export const toolDefs = [
  defineTool({
    name: 'get_weather',
    description: '查询指定城市的实时天气',
    schema: getWeatherArgs,
    handler: async ({ city }) => getWeather(city),
  }),
  defineTool({
    name: 'get_order',
    description: '根据订单号查询订单状态',
    schema: getOrderArgs,
    handler: async ({ orderId }) => getOrder(orderId),
  }),
  // defineTool({
  //   name: 'read_file',
  //   description: '读取工作目录内的文本文件。大文件请指定行范围。',
  //   schema: readFileArgs,
  //   handler: async ({ path: p, start, end }) => readFile(p, start, end),
  // }),
  // defineTool({
  //   name: 'write_file',
  //   description: '把内容写入工作目录内的文件（覆盖原文件）。',
  //   schema: writeFileArgs,
  //   handler: async ({ path: p, content }) => writeFile(p, content),
  // }),
  defineTool({
    name: 'read_file',
    description: '读取工作目录内的文本文件。',
    schema: readFileArgs,
    handler: async ({ path: p, start, end }, { signal }) =>
      readFile(p, start, end, signal),
  }),
  defineTool({
    name: 'write_file',
    description: '把内容写入工作目录内的文件（覆盖原文件）。',
    schema: writeFileArgs,
    handler: async ({ path: p, content }, { signal }) =>
      writeFile(p, content, signal),
  }),
  defineTool({
    name: 'run_command',
    description: '在工作目录内执行一条命令（有白名单），返回 stdout/stderr。超时 60s。',
    schema: runCommandArgs,
    handler: async ({ command }) => runCommand(command),
  }),
];

// ============ 派生给 OpenAI 的 tools 数组 ============

function toOpenAITool(def: ToolDef<z.ZodTypeAny>): ChatCompletionTool {
  const json = z.toJSONSchema(def.schema, {
    io: 'input',          // 输入视角，忽略 .refine() 等输出校验
    target: 'draft-7',    // 兼容性最好
    unrepresentable: 'any',
  }) as Record<string, unknown>;

  // 部分兼容服务（硅基流动等）不认 $schema，删掉
  delete json.$schema;

  return {
    type: 'function',
    function: {
      name: def.name,
      description: def.description,
      parameters: json,
    },
  };
}

export const tools: ChatCompletionTool[] = toolDefs.map(toOpenAITool);