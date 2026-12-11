import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ClientGrpc } from '@nestjs/microservices';
import { Observable } from 'rxjs';

interface HelloServiceClient {
  sayHello(data: { name: string }): Observable<{ message: string }>;
}


@Injectable()
export class GrpcService implements OnModuleInit, OnModuleDestroy {

    private helloService: HelloServiceClient;

    constructor(@Inject('HELLO_PACKAGE') private client: ClientGrpc) {}

    onModuleInit() {
        this.helloService = this.client.getService('HelloService');
    }

    onModuleDestroy() {
        console.log('onModuleDestroy')
    }

    async sayHello(name: string) {
        return this.helloService.sayHello({ name });
    }

    // async createUser(name: string, email: string) {
    //     return this.userService.createUser({ name, email });
    // }
}
