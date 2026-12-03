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

    // @Post('stream/ndjson')
    // @HttpCode(200)
    // @Header('Content-Type', 'application/x-ndjson; charset=utf-8')
    // @Header('Cache-Control', 'no-cache, no-transform')
    // @Header('X-Accel-Buffering', 'no')
    // @Header('Connection', 'keep-alive')
    // @Header('Content-Encoding', 'identity')
    // async ndjson(
    //     @Body() body: { task: string },
    //     @Res({ passthrough: true }) res: Response,
    // ): Promise<AsyncIterable<AgentEvent>> {
    
    @Post("stream/ndjson")
    async ndjson(
        @Body() body: { task: string },
        @Res() res: Response,
    ): Promise<void> {
        const ctrl = new AbortController();

        res.status(200);
        res.set({
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        });
        
        res.flushHeaders();

        const heartbeatTimer = setInterval(() => {
            if(!res.destroyed && !res.writableEnded){
                res.write(JSON.stringify({'type':'heartbeat'}) + "\n");
            }
        }, 25_000)


        // res.on('close', () => ctrl.abort());
         // 监听响应连接关闭：正常结束和客户端断开都会触发。
        const onClose = () => {
            clearInterval(heartbeatTimer);
            if (!res.writableEnded) {
            ctrl.abort();
            }
        };
        res.once("close", onClose);

        // return this.aiService.runAgent(body.task, { signal: ctrl.signal });
        try {
            for await (const event of this.aiService.runAgent(body.task, {
                signal: ctrl.signal,
            })) {
                if (res.destroyed || res.writableEnded) break;
                res.write(JSON.stringify(event) + "\n");
            }
        } catch (error: unknown){
             if (!res.destroyed && !res.writableEnded) {
                res.write(JSON.stringify({
                    type: "error",
                    code: "INTERNAL_ERROR",
                    message: error instanceof Error ? error.message : String(error),
                }) + "\n");
            }
        } finally {
            clearInterval(heartbeatTimer);
            res.off("close", onClose);

            if (!res.destroyed && !res.writableEnded) {
                res.end();
            }
        }
    }
}
