import { GrpcOptions, Transport } from '@nestjs/microservices';
import { join } from 'node:path';

export const microserviceConfig = {
    grpc: {
        transport: Transport.GRPC,
        options: {
            package: ['hero', 'hello'],
            protoPath: [
                join(__dirname, './proto/hero.proto'),
                join(__dirname, './proto/hello.proto'),
            ],
            url: '0.0.0.0:5000',
            channelOptions: {
                'grpc.service_config': JSON.stringify({
                    methodConfig: [{
                        name: [{}],
                        timeout: '5s',
                        retryPolicy: {
                            maxAttempts: 4,
                            initialBackoff: '1s',
                            maxBackoff: '2s',
                            backoffMultiplier: 2,
                            retryableStatusCodes: ['UNAVAILABLE'],
                        },
                    }],
                }),
            },
            keepalive: {
                keepaliveTimeMs: 30000,
                keepaliveTimeoutMs: 10000,
            },
        }
    } satisfies GrpcOptions,
}

