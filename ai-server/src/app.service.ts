import { Injectable, Inject, type LoggerService } from '@nestjs/common';

@Injectable()
export class AppService {

  constructor(@Inject('APP_LOGGER') private readonly logger: LoggerService) {}

  getHello(): string {
    try {
      // Simulate some processing logic
      // const result = 'Hello World!';
      // return result;
      throw new Error('Simulated error for testing');
    }catch (error) {
      this.logger.error('Error in getHello:', error);
      return 'An error occurred while processing your request.';
    }
    // return 'Hello World!';
  }
}
