import { Controller, Get } from '@nestjs/common';
import { GrpcService } from './grpc.service';

@Controller('grpc')
export class GrpcController {
    constructor(private readonly GrpcService: GrpcService) {}

    @Get()
    getHello() {
        return this.GrpcService.sayHello('yuu');
    }
}