import { Module } from '@nestjs/common';
import { SentryModule } from '@sentry/nestjs/setup';
import { AppController } from './app.controller.js';
import { AppGateway, EventsGateway } from './app.gateway.js';

@Module({
  imports: [SentryModule.forRoot()],
  controllers: [AppController],
  providers: [AppGateway, EventsGateway],
})
export class AppModule {}
