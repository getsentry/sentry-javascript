import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { Request, Response } from 'express';

export class ExampleNotFoundError extends Error {}

export class ExampleRedirectError extends Error {}

function getStatusCode(exception: unknown): number {
  if (exception instanceof ExampleRedirectError) {
    return 302;
  }
  return exception instanceof ExampleNotFoundError ? 404 : 501;
}

@Catch()
export class ExampleCatchAllFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const statusCode = getStatusCode(exception);

    response.status(statusCode).json({
      statusCode,
      timestamp: new Date().toISOString(),
      path: request.url,
      message: 'Example exception was handled by catch-all filter!',
    });
  }
}

@Catch()
export class ExampleChildCatchAllFilter extends ExampleCatchAllFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    super.catch(exception, host);
  }
}
