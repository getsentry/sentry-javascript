// Import this first
import './instrument';

// Import other modules
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { UndecoratedGlobalGuard } from './undecorated-components';

const PORT = 3030;

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalGuards(new UndecoratedGlobalGuard());
  await app.listen(PORT);
}

bootstrap();
