import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { Request, Response } from 'express';
import { ExampleStatusError } from './example-catch-all-filter.exception.js';

@Catch()
export class ExampleCatchAllFilter implements ExceptionFilter {
  // Async, so that the SDK must wait for the promise of the filter before it reads the response status.
  async catch(exception: unknown, host: ArgumentsHost): Promise<void> {
    await Promise.resolve();

    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const statusCode = exception instanceof ExampleStatusError ? exception.responseStatus : 501;

    response.status(statusCode).json({
      statusCode,
      timestamp: new Date().toISOString(),
      path: request.url,
      message: 'Example exception was handled by catch-all filter!',
    });
  }
}
