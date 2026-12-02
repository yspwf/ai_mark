import { Controller, Get } from '@nestjs/common';
import { UserService } from './user.service';
import { UserDto } from './user.dto';

@Controller('users')
export class UserController {
    constructor(private readonly userService: UserService) {}

    @Get()
    // @ZodResponse({type: [UserDto]})
    async list(): Promise<UserDto[]> {
        return  await this.userService.list();
    }
}