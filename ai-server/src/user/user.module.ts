import { Module } from '@nestjs/common';
import { UserController } from './user.controller';
import { UserService } from './user.service';
import { NotificationService } from './notification.service';
import { EventModule } from '../event/event.module';

@Module({
    imports: [EventModule],
    controllers: [UserController],
    providers: [UserService, NotificationService],
    exports: [UserService],
})
export class UserModule {}
