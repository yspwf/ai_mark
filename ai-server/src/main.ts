const start = performance.now();
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { MicroserviceOptions } from '@nestjs/microservices';
import { microserviceConfig } from './grpc/microservice.config';
import * as v8 from 'v8';
import rateLimit from 'express-rate-limit';
import { TimeoutInterceptor } from './interceptors/timeout.interceptor';
import { TimeoutFilter } from './filters/timeout.filter';

async function bootstrap() {
  // 配置垃圾回收
  v8.setFlagsFromString('--max_old_space_size=4096');

  const app = await NestFactory.create(AppModule, {
    logger: new (await import('./log/logger.service.js')).WinstonLoggerService(),
  });

  app.connectMicroservice<MicroserviceOptions>(microserviceConfig.grpc);
  await app.startAllMicroservices();

  app.useGlobalInterceptors(new TimeoutInterceptor()); // 注册全局拦截器
   app.useGlobalFilters(new TimeoutFilter()); // 注册超时异常过滤器

   // API限流配置
  app.use(
    rateLimit({
      windowMs: 15 * 60 * 1000, // 15分钟
      max: 100, // 每个IP限制请求数
      message: '请求过于频繁，请稍后再试'
    }),
  );

  // 定期强制垃圾回收
  if (typeof global.gc === 'function') {
    setInterval(() => {
      global.gc?.();
    }, 30000);
  }

  await app.listen(process.env.PORT ?? 3003);
  const durationMs = performance.now() - start;

  console.log(`启动时间: ${durationMs} ms`)
}

// await bootstrap();

bootstrap().catch((err) => {
  console.error('应用启动失败:', err);
  process.exit(1);
});
