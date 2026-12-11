import { Controller, Get, Inject, LoggerService } from '@nestjs/common';
import { AppService } from './app.service.js';
import {
  AppConfig,
  DatabaseConfig,
  JwtConfig,
  RedisConfig
} from './config/configuration';
import { ConfigService } from '@nestjs/config';
import { InjectConfig } from './config/inject-config.decorator.js';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly configService: ConfigService,
    @InjectConfig('app') private readonly appConfig: AppConfig,
    @InjectConfig('database') private readonly databaseConfig: DatabaseConfig,
    @InjectConfig('redis') private readonly redisConfig: RedisConfig,
    @InjectConfig('jwt') private readonly jwtConfig: JwtConfig,
    @Inject('APP_LOGGER') private readonly logger: LoggerService
  ) {}

  @Get('/error')
  getHello(): string {
    // const app = this.configService.get<AppConfig>('app');
    // console.log('App Name:', app);
    // const db = this.configService.get<DatabaseConfig>('database');
    // console.log('Database Config:', db);
    // const redis = this.configService.get<RedisConfig>('redis');
    // console.log('Redis Config:', redis);
    // const jwt = this.configService.get<JwtConfig>('jwt');
    // console.log('JWT Config:', jwt);
    // return this.appService.getHello();

    this.logger.log('Doing something...');
    // 其它逻辑
    // try {
    //   // 尝试可能引发错误的操作
    //   this.logger.warn('Warning something...');
    //   throw new Error('Error eccounter on Warning something');
    // } catch (error:unknown) {
    //   // console.log("error===============", error)
    //   error instanceof Error ? this.logger.error("An error occurred:", error) : this.logger.error(`An error occurred: ${String(error)}`);
    //   // // console.log("error===============", stack)
    //   // // this.logger.error('An error occurred', stack);
    //   // this.logger.error('An error occurred:', error);
    //   //  if (error instanceof Error) {
    //   //   this.logger.error("An error occurred:", error);
    //   // } else {
    //   //   this.logger.error(`An error occurred: ${String(error)}`);
    //   // }
    // }
    return this.appService.getHello();
  }

  @Get('config')
  getConfig() {
    return {
      app: this.appConfig,
      database: this.databaseConfig,
      redis: this.redisConfig,
      jwt: this.jwtConfig
    };
  }
}
