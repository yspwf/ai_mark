import { Controller, Get, Header, HttpCode, Post, Res, Body } from '@nestjs/common';
import { AiService } from './ai.service';
import { AgentEvent } from './type';
import type { Response } from 'express';

@Controller('ai')
export class AiController {
    constructor(private readonly aiService: AiService) {}

    @Get()
    async findAll() {
        return await this.aiService.runAgent();
    }

    @Post('stream/ndjson')
    @HttpCode(200)
    @Header('Content-Type', 'application/x-ndjson; charset=utf-8')
    @Header('Cache-Control', 'no-cache, no-transform')
    @Header('X-Accel-Buffering', 'no')
    async ndjson(
        @Body() body: { task: string },
        @Res({ passthrough: true }) res: Response,
    ): Promise<AsyncIterable<AgentEvent>> {
        const ctrl = new AbortController();
        res.on('close', () => ctrl.abort());
        return this.aiService.runAgent(body.task, { signal: ctrl.signal });
    }
}
