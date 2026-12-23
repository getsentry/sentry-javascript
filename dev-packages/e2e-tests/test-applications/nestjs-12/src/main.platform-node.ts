// Loaded via `node --import ./dist/instrument.js`, see `main.ts`.
import './instrument.js';

import { NestFactory } from '@nestjs/core';
import { NodeAdapter } from '@nestjs/platform-node';
import { AppModule } from './app.module.js';

const PORT = 3030;

async function bootstrap() {
  const app = await NestFactory.create(AppModule, new NodeAdapter());
  await app.listen(PORT);
}

bootstrap();
