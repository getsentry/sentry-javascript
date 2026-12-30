import { MiddlewareConsumer, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { SentryGlobalFilter, SentryModule } from '@sentry/nestjs/setup';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ExampleGlobalFilter } from './example-global.filter';
import { DecoratedExcludeMiddleware, UndecoratedExcludeMiddleware } from './example-exclude.middleware';
import { ExampleFilteredMiddleware } from './example-filtered.middleware';
import { SameNameMiddleware } from './example-same-name.middleware';
import { ExampleMiddleware } from './example.middleware';
import { ScheduleService } from './schedule.service';

@Module({
  imports: [SentryModule.forRoot(), ScheduleModule.forRoot()],
  controllers: [AppController],
  providers: [
    AppService,
    ScheduleService,
    {
      provide: APP_FILTER,
      useClass: SentryGlobalFilter,
    },
    {
      provide: APP_FILTER,
      useClass: ExampleGlobalFilter,
    },
  ],
})
export class AppModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(ExampleMiddleware).forRoutes('test-middleware-instrumentation');
    consumer.apply(ExampleFilteredMiddleware).forRoutes('test-middleware-filter');
    consumer.apply(SameNameMiddleware).forRoutes('test-middleware-same-name');
    consumer
      .apply(DecoratedExcludeMiddleware, UndecoratedExcludeMiddleware)
      .exclude('test-middleware-exclude/excluded')
      .forRoutes('test-middleware-exclude/included', 'test-middleware-exclude/excluded');
  }
}
