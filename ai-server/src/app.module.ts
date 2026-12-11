import { Module, MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
// import { AiModule } from './aiModule/ai.module';
import { AiModule } from './myAi/ai.module';
import { HealthController } from './health.controller';
import { TerminusModule } from '@nestjs/terminus';
import { WinstonLoggerService } from './log/logger.service';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ZodValidationPipe, ZodSerializerInterceptor, ZodValidationException } from 'nestjs-zod';
import { UserModule } from './user/user.module';
import { ConfigModule, getConfigToken } from '@nestjs/config';
import Appload, {databaseConfig, dbConfig, type DBConfig, jwtConfig, redisConfig} from './config/configuration';
import { TypeOrmModule  } from '@nestjs/typeorm';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { RequestLoggerMiddleware } from './middleware/request-logger.middleware';
import { ApiKeyMiddleware } from './middleware/apiKeyMiddleware';
import { ErrorHandlerMiddleware } from './middleware/errorHandler.middleware';
import { TransformRequestMiddleware } from './middleware/transformRequest.middleware';
import { ValidationMiddleware } from './middleware/validation.middleware';
import { HeroModule } from './grpc/hero/hero.module';
import { GrpcModule } from './grpc/grpcClient/grpc.module';

let dbCfg: DBConfig;
@Module({
  imports: [
    GrpcModule,
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: ['.env', '.env.local'],
      cache: true,
      load: [() => ({}), Appload, databaseConfig, redisConfig, jwtConfig, dbConfig], // 可以在这里加载自定义配置
    }),
    AiModule, 
    UserModule,
    TerminusModule.forRoot({
      // Terminus配置
      gracefulShutdownTimeoutMs: 1000
    }),
    // TypeOrmModule.forRootAsync({
    //   imports: [ConfigModule],
    //   // useFactory: async (dbcfg: DBConfig) => ({
    //   //   host: dbcfg.host,
    //   //   port: dbcfg.port,
    //   //   username: dbcfg.username,
    //   //   password: dbcfg.password,
    //   //   database: dbcfg.database,
    //   //   type: 'postgres',
    //   //   // autoLoadEntities: true,
    //   //   // synchronize: true, // 在生产环境中请谨慎使用
    //   // }),
    //   useFactory: async (dbcfg: DBConfig) => ({
    //         host: dbcfg.host,
    //         port: dbcfg.port,
    //         username: dbcfg.username,
    //         password: dbcfg.password,
    //         database: dbcfg.database,
    //         type: "postgres" as const,
    //   }),
    //   inject: [getConfigToken('db')],
    // }),
    ThrottlerModule.forRoot([{
      ttl: 60_000, // 时间窗口：60秒
      limit: 10, // 最大请求数
    }]),
    HeroModule
  ],
  controllers: [AppController, HealthController],
  providers: [
    AppService,
    {
      provide: 'APP_LOGGER',
      useClass: WinstonLoggerService,
    },
    {
      provide: APP_PIPE,
      useClass: ZodValidationPipe,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ZodSerializerInterceptor,
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    }
    // {
    //   provide: APP_FILTER,
    //   useClass: ZodValidationException,
    // }
  ],
})
export class AppModule implements NestModule{
  configure(consumer: MiddlewareConsumer):void {
    consumer.apply(RequestLoggerMiddleware, ApiKeyMiddleware, ErrorHandlerMiddleware, TransformRequestMiddleware, ValidationMiddleware).forRoutes('*');
  }
}
