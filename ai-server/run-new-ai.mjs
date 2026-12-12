import { createServer } from 'vite';

const server = await createServer({
  configFile: false,
  server: { middlewareMode: true },
  appType: 'custom',
});

try {
  const { runLiveTest } = await server.ssrLoadModule('/src/newAi/live-test.ts');
  await runLiveTest();
} catch (error) {
  console.error('实际调用失败：', error);
  process.exitCode = 1;
} finally {
  await server.close();
}
