import { Catch, ExceptionFilter, Logger } from '@nestjs/common';

// Returns nothing, so Nest gives the exception to its default filter.
@Catch()
export class ExampleLoggingFilter implements ExceptionFilter {
  private readonly logger = new Logger(ExampleLoggingFilter.name);

  catch(exception: unknown): void {
    this.logger.warn(`A resolver failed: ${String(exception)}`);
  }
}
