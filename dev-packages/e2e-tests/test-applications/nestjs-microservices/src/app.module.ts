import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { SentryModule } from '@sentry/nestjs/setup';
import { AppController } from './app.controller';
import { MicroserviceController } from './microservice.controller';

@Module({
  imports: [
    SentryModule.forRoot(),
    ClientsModule.register([
      {
        name: 'MATH_SERVICE',
        transport: Transport.TCP,
        options: {
          host: '127.0.0.1',
          port: 3040,
        },
      },
    ]),
  ],
  controllers: [AppController, MicroserviceController],
})
export class AppModule {}
