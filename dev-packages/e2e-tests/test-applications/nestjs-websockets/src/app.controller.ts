import { Controller, Get } from '@nestjs/common';
import { ExternalContextCreator } from '@nestjs/core';

@Controller()
export class AppController {
  constructor(private readonly externalContextCreator: ExternalContextCreator) {}

  @Get('/test-transaction')
  testTransaction() {
    return { message: 'ok' };
  }

  // Runs a handler in a context that is not HTTP, RPC or WebSocket, the way `@nestjs/graphql`, `@nestjs/mcp` and
  // Necord do. The SDK has no mechanism type of its own for the `necord` context.
  @Get('/test-external-context-exception')
  async testExternalContextException() {
    const handler = this.externalContextCreator.create(
      this,
      this.throwInExternalContext,
      'throwInExternalContext',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'necord',
    );

    try {
      await handler();
    } catch (e) {
      return { toolError: (e as Error).message };
    }
  }

  throwInExternalContext() {
    throw new Error('This is an exception in an external context');
  }
}
