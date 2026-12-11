import { applyDecorators, SetMetadata } from '@nestjs/common';

export function MemorySafe(options: { timeout?: number } = {}) {
  return applyDecorators(
    SetMetadata('memory-safe', true),
    SetMetadata('timeout', options.timeout || 30000),
  );
}

