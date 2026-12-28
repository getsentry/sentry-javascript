import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class ExampleCatchAllFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    response.status(501).json({
      statusCode: 501,
      timestamp: new Date().toISOString(),
      path: request.url,
      message: 'Example exception was handled by catch-all filter!',
    });
  }
}
