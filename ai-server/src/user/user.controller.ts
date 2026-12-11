import { Controller, Get } from '@nestjs/common';
import { UserService } from './user.service';
import { UserDto } from './user.dto';
import { EventBusService } from '../event/eventBus.service';

@Controller('users')
export class UserController {
    constructor(
        private readonly userService: UserService,
        private readonly eventBusService: EventBusService
    ) {}

    @Get()
    // @ZodResponse({type: [UserDto]})
    async list(): Promise<UserDto[]> {
         await this.eventBusService.publish('user.created', {name:'hhh'});
        return  await this.userService.list();
    }
}