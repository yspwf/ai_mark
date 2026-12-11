// src/common/filters/timeout.filter.ts
import { ExceptionFilter, Catch, ArgumentsHost, HttpStatus } from '@nestjs/common';
import { TimeoutError } from 'rxjs';
import { Response } from 'express';
 
@Catch(TimeoutError)
export class TimeoutFilter implements ExceptionFilter {
  catch(exception: TimeoutError, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
 
    response.status(HttpStatus.GATEWAY_TIMEOUT).json({
      statusCode: HttpStatus.GATEWAY_TIMEOUT,
      message: '请求处理超时，请稍后重试',
      timestamp: new Date().toISOString(),
    });
  }
}