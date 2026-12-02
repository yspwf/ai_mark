import { Injectable } from '@nestjs/common';

@Injectable()
export class UserService {
    
    async list() {
        // Simulate fetching user data from a database or external service
        const users = [
            { id: 1, name: 'Alice' },
            { id: 2, name: 'Bob' },
            { id: 3, name: 'Charlie' },
        ];
        return users;
    }
}