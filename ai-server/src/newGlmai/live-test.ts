import { randomUUID } from 'node:crypto';
import { createDemoService } from './index.js';
import { runConsole } from './console.js';

export async function runLiveTest(): Promise<void> {
  const diagnostics = process.env.NEWGLMAI_DEBUG === '1'
    ? (event: unknown) => process.stderr.write(`[turn] ${JSON.stringify(event)}\n`)
    : undefined;
  const service = createDemoService("sk-aaqvxuzrclquxrfjnufjcbwrudqotpgmvwuirnazzsmmeudw", diagnostics);
  const sessionId = randomUUID();
  await runConsole({ service, sessionId, principalId: 'demo-user', input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
}
