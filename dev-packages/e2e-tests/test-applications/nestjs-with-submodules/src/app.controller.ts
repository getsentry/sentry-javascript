import { Controller, Get, Param, UseFilters } from '@nestjs/common';
import { flush } from '@sentry/nestjs';
import { ExampleExceptionLocalFilter } from './example-local.exception';
import { ExampleLocalFilter } from './example-local.filter';
import { ExampleExceptionSpecificFilter } from './example-specific.exception';
import { ExampleSuperFilter } from './example-super.filter';

@Controller()
@UseFilters(ExampleLocalFilter)
export class AppController {
  @Get('test-exception/:id')
  testException(@Param('id') id: string) {
    throw new Error(`This is an exception with id ${id}`);
  }

  @Get('test-string-exception-super-filter')
  @UseFilters(ExampleSuperFilter)
  testStringExceptionSuperFilter() {
    throw 'This is a thrown string';
  }

  @Get('test-4xx-exception-super-filter')
  @UseFilters(ExampleSuperFilter)
  test4xxExceptionSuperFilter() {
    // The shape of an error from `http-errors`, which Nest answers with its `statusCode`.
    throw Object.assign(new Error('This is a payload too large error'), { statusCode: 413 });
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
