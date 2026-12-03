import {
  Inject,
  Injectable,
  type LoggerService,
  type NestMiddleware,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

@Injectable()
export class RequestLoggerMiddleware implements NestMiddleware {
  constructor(
    @Inject('APP_LOGGER')
    private readonly logger: LoggerService,
  ) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const start = Date.now();

    res.once('finish', () => {
      const duration = Date.now() - start;
      const statusCode = res.statusCode;

      // 不记录查询参数，避免将 token 等敏感信息写入日志。
      const path = req.originalUrl.split('?')[0];

      const message =
        `${req.method} ${path} HTTP/${req.httpVersion} ` +
        `${req.ip} ${statusCode} ${duration}ms ` +
        `${req.get('user-agent') ?? '-'}`;

      if (statusCode >= 500) {
        this.logger.error(message);
      } else if (statusCode >= 400) {
        this.logger.warn(message);
      } else {
        this.logger.log(message);
      }
    });

    next();
  }
}