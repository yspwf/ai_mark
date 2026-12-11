import { Injectable } from '@nestjs/common';
import { EventBusService } from '../event/eventBus.service';

@Injectable()
export class NotificationService {
  constructor(private readonly eventBus: EventBusService) {
    // 订阅事件
    this.eventBus.subscribe('user.created', this.handleOrderCreated.bind(this));
  }

  private async handleOrderCreated(info: any) {
    console.log("events info=============", info)
  }
}
