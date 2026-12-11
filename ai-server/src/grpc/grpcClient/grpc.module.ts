import { Module } from '@nestjs/common';
import { GrpcController } from './grpc.controller';
import { GrpcService } from './grpc.service';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { microserviceConfig } from '../microservice.config';

@Module({
    imports: [
        ClientsModule.register([
            {
                name:'HELLO_PACKAGE',
                ...microserviceConfig.grpc
            }
        ])
    ],
    controllers: [GrpcController],
    providers: [GrpcService],
    exports: [GrpcService],
})
export class GrpcModule {}