import { Catch, ExceptionFilter, Logger } from '@nestjs/common';
import { SentryExceptionCaptured } from '@sentry/nestjs';

// These filters return nothing, so Nest gives the exception to its default filter.

@Catch()
export class ExampleLoggingFilter implements ExceptionFilter {
  private readonly logger = new Logger(ExampleLoggingFilter.name);

  catch(exception: unknown): void {
    this.logger.warn(`A resolver failed: ${String(exception)}`);
  }
}

@Catch()
export class ExampleCapturedLoggingFilter implements ExceptionFilter {
  private readonly logger = new Logger(ExampleCapturedLoggingFilter.name);

  @SentryExceptionCaptured()
  catch(exception: unknown): void {
    this.logger.warn(`A resolver failed: ${String(exception)}`);
  }
}
