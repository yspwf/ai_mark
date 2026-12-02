#!/usr/bin/env node
/**
 * free-port.js — 端口占用自动清理脚本
 *
 * 用法:
 *   node scripts/free-port.js [port]   # 默认 3003
 *   node scripts/free-port.js 3003
 *
 * 在 package.json 中集成:
 *   "scripts": {
 *     "dev": "node scripts/free-port.js 3003 && nest start --watch",
 *     "start": "node scripts/free-port.js 3003 && node dist/main.js"
 *   }
 */
// const net = require('node:net');
// const { exec, execSync } = require('node:child_process');

import net from 'node:net';
import { exec, execSync } from 'node:child_process';

const PORT = Number(process.argv[2]) || 3003;
const isWindows = process.platform === 'win32';

/** 探测端口是否被占用（不真正监听，探测后释放） */
function isPortInUse(port) {
  return new Promise((resolve) => {
    const tester = net.createServer()
      .once('error', (err) => resolve(err.code === 'EADDRINUSE'))
      .once('listening', () => tester.close(() => resolve(false)))
      .listen(port, '0.0.0.0');
  });
}

/** 拿到占用端口的 PID 列表 */
function getPidsOnPort(port) {
  try {
    if (isWindows) {
      // netstat 输出示例: TCP    0.0.0.0:3003   0.0.0.0:0   LISTENING   41484
      const out = execSync(`netstat -ano | findstr :${port}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
      return [...new Set(
        out.split('\n')
          .filter((l) => /\sLISTENING\s/.test(l))
          .map((l) => l.trim().split(/\s+/).pop())
          .filter((pid) => /^\d+$/.test(pid))
      )];
    } else {
      const out = execSync(`lsof -ti :${port} 2>/dev/null || true`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      return out ? [...new Set(out.split('\n'))] : [];
    }
  } catch {
    return [];
  }
}

/** 按 PID 结束进程（Windows 连带子进程树一起杀） */
function killPid(pid) {
  return new Promise((resolve, reject) => {
    const cmd = isWindows ? `taskkill /PID ${pid} /F /T` : `kill -9 ${pid}`;
    exec(cmd, (err, stdout, stderr) =>
      err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout.trim())
    );
  });
}

(async () => {
  if (!await isPortInUse(PORT)) {
    console.log(`✅ 端口 ${PORT} 未被占用，无需处理`);
    return;
  }

  console.log(`⚠️  端口 ${PORT} 已被占用，正在查找并结束占用进程...`);
  const pids = getPidsOnPort(PORT);

  if (!pids.length) {
    console.error(`❌ 未能定位占用端口 ${PORT} 的进程，请手动检查（Windows: netstat -ano | findstr :${PORT}）`);
    process.exit(1);
  }

  for (const pid of pids) {
    try {
      await killPid(pid);
      console.log(`✅ 已结束进程 PID=${pid}`);
    } catch (e) {
      console.error(`❌ 结束进程 PID=${pid} 失败: ${e.message}`);
      process.exit(1);
    }
  }

  // 等待系统回收端口后复查
  await new Promise((r) => setTimeout(r, 500));
  if (await isPortInUse(PORT)) {
    console.error(`❌ 端口 ${PORT} 仍被占用`);
    process.exit(1);
  }
  console.log(`✅ 端口 ${PORT} 已释放，可以启动应用了`);
})();