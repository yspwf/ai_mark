import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { timeout } from 'rxjs/operators';

@Injectable()
export class MemoryGuardInterceptor implements NestInterceptor {
  constructor(private reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const isMemorySafe = this.reflector.get('memory-safe', context.getHandler());
    const timeoutValue = this.reflector.get('timeout', context.getHandler());

    if (isMemorySafe) {
      return next.handle().pipe(
        timeout(timeoutValue),
      );
    }

    return next.handle();
  }
}