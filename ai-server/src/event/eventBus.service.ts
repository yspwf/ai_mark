import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';


@Injectable()
export class EventBusService {

    constructor(private readonly eventEmitter: EventEmitter2){}


    async publish(event: string, payload: any){
        this.eventEmitter.emit(event, payload);
    }

    async subscribe(event:string, callback: (payload: any) => void){
        this.eventEmitter.on(event, callback)
    }
    
}