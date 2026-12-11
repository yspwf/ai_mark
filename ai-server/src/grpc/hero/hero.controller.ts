import { Controller, Get } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { HeroService } from './hero.service';

@Controller('Heros')
export class HeroController {
    constructor(private readonly heroService: HeroService) {}

    @GrpcMethod('HeroService', 'FindAll')
    async findAll() {
        return { heroes: await this.heroService.findAll() };
    }

    @GrpcMethod('HeroService', 'FindOne')
    async findOne(data: {id:number}){
        return await this.heroService.findOne(data.id)
    }


    @GrpcMethod('HelloService', 'SayHello')
    async hello(data:{name:string}): Promise<{ message: string }>{
        console.log("data===", data);
        return { message: `Hello, ${data.name}` };
    }
}
