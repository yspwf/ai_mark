import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { createServer } from 'vite';

for (const file of ['.env', '.env.local']) {
  if (existsSync(file)) loadEnvFile(file);
}

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true },
  appType: 'custom',
});

try {
  const { runLiveTest } = await server.ssrLoadModule('/src/gmlai/live-test.ts');
  await runLiveTest();
} catch (error) {
  console.error('实际调用失败：', error);
  process.exitCode = 1;
} finally {
  await server.close();
}
