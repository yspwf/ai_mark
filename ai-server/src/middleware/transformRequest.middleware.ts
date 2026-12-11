import {
  Injectable,
  type NestMiddleware,
} from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';


@Injectable()
export class TransformRequestMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const query: Record<string, unknown> = { ...req.query };
    // 标准化查询参数
    if (typeof query.page === 'string') {
      query.page = parseInt(query.page, 10) || 1;
    }
    if (typeof query.limit === 'string') {
      query.limit = parseInt(query.limit, 10) || 10;
    }
    Object.defineProperty(req, 'query', {
      value: query,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    next();
  }
}
