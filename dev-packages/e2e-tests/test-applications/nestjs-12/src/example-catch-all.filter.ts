import { ArgumentsHost, Catch, ExceptionFilter, Logger } from '@nestjs/common';
import { Request, Response } from 'express';
import { ExampleNotFoundError, ExampleRedirectError } from './example-catch-all-filter.exception.js';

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
export class ExampleParentCatchAllFilter implements ExceptionFilter {
  private readonly logger = new Logger(ExampleParentCatchAllFilter.name);

  catch(exception: unknown, _host: ArgumentsHost): void {
    this.logger.warn(`A handler failed: ${String(exception)}`);
  }
}

@Catch()
export class ExampleChildCatchAllFilter extends ExampleParentCatchAllFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    super.catch(exception, host);

    host.switchToHttp().getResponse<Response>().status(404).json({ statusCode: 404 });
  }
}
