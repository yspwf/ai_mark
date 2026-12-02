import { z } from 'zod';
import { createZodDto, type ZodDto } from 'nestjs-zod';

export const UserSchema = z.object({
    // id: z.uuid(),
    id: z.number().int().positive(),
    name: z.string().min(2).max(100),
});

const UserDtoBase: ZodDto<typeof UserSchema, false> = createZodDto(UserSchema);

export class UserDto extends UserDtoBase {}