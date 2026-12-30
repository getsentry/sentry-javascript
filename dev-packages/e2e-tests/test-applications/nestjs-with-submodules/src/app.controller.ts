import { Controller, Get, Res, UseFilters } from '@nestjs/common';
import { Response } from 'express';
import { flush } from '@sentry/nestjs';
import { ExampleExceptionLocalFilter } from './example-local.exception';
import { ExampleLocalFilter } from './example-local.filter';
import { ExampleExceptionSpecificFilter } from './example-specific.exception';
import { ExampleSuperFilter } from './example-super.filter';

@Controller()
@UseFilters(ExampleLocalFilter)
export class AppController {
  @Get('test-exception-after-response-super-filter')
  @UseFilters(ExampleSuperFilter)
  testExceptionAfterResponseSuperFilter(@Res() response: Response) {
    response.status(404).json({ message: 'Not found' });
    throw new Error('This is an exception after a 404 response');
  }

  @Get('flush')
  async flush() {
    await flush();
  }

  @Get('example-exception-specific-filter')
  async exampleExceptionGlobalFilter() {
    throw new ExampleExceptionSpecificFilter();
  }

  @Get('example-exception-local-filter')
  async exampleExceptionLocalFilter() {
    throw new ExampleExceptionLocalFilter();
  }
}
