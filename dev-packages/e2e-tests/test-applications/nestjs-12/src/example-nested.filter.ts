import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import { Response } from 'express';

@Catch()
export class ExampleBaseFilter implements ExceptionFilter {
  catch(_exception: unknown, _host: ArgumentsHost): void {}
}

@Catch()
export class ExampleNotFoundFilter extends ExampleBaseFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    super.catch(exception, host);

    host.switchToHttp().getResponse<Response>().status(404).json({ statusCode: 404 });
  }
}
