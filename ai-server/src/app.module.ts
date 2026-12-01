import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
// import { AiModule } from './aiModule/ai.module';
import { AiModule } from './myAi/ai.module';
import { HealthController } from './health.controller';
import { TerminusModule } from '@nestjs/terminus';

@Module({
  imports: [AiModule,
     TerminusModule.forRoot({
      // Terminus配置
      gracefulShutdownTimeoutMs: 1000,
      // healthChecksTimeout: 1500,
    }),
  ],
  controllers: [AppController, HealthController],
  providers: [AppService],
})
export class AppModule {}
