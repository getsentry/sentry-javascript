import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class ExampleCatchAllFilter implements ExceptionFilter {
  // Async, so that the SDK must wait for the promise of the filter before it reads the response status.
  async catch(_exception: unknown, host: ArgumentsHost): Promise<void> {
    await Promise.resolve();

    const ctx = host.switchToHttp();
    const statusCode = Number(ctx.getRequest<Request>().params.status);

    ctx.getResponse<Response>().status(statusCode).json({ statusCode });
  }
}
