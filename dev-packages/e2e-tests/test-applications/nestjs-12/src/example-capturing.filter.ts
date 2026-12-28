import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { Response } from 'express';

@Catch()
export class ExampleCapturingFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const eventId = Sentry.captureException(exception, { tags: { feature: 'checkout' } });

    host.switchToHttp().getResponse<Response>().status(500).json({ eventId });
  }
}
