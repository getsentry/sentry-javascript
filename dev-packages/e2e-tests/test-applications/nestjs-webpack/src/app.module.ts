import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';

// No `SentryModule` from `@sentry/nestjs/setup`: this app checks that `Sentry.init()` alone is sufficient.
@Module({
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
