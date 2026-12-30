import { Controller, Get, Param, ParseIntPipe, UseFilters, UseGuards, UseInterceptors } from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { AppService } from './app.service.js';
import { AsyncInterceptor } from './async-example.interceptor.js';
import { bootWarnings } from './boot-logger.js';
import { ExampleCapturingFilter } from './example-capturing.filter.js';
import { ExampleStatusError } from './example-catch-all-filter.exception.js';
import { ExampleCatchAllFilter } from './example-catch-all.filter.js';
import { ExampleInterceptor1 } from './example-1.interceptor.js';
import { ExampleInterceptor2 } from './example-2.interceptor.js';
import { ExampleNotFoundFilter } from './example-nested.filter.js';
import { ExampleExceptionGlobalFilter } from './example-global-filter.exception.js';
import { ExampleExceptionLocalFilter } from './example-local-filter.exception.js';
import { ExampleLocalFilter } from './example-local.filter.js';
import { ExampleGuard } from './example.guard.js';
import { RejectingGuard } from './rejecting.guard.js';
import { ThrowingGuard } from './throwing.guard.js';

@Controller()
@UseFilters(ExampleLocalFilter)
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('boot-warnings')
  getBootWarnings() {
    return bootWarnings;
  }

  @Get('test-transaction')
  testTransaction() {
    return this.appService.testTransaction();
  }

  @Get('test-middleware-instrumentation')
  testMiddlewareInstrumentation() {
    return this.appService.testSpan();
  }

  @Get('test-guard-instrumentation')
  @UseGuards(ExampleGuard)
  testGuardInstrumentation() {
    return {};
  }

  @Get('test-guard-rejection/:id')
  @UseGuards(RejectingGuard)
  testGuardRejection() {
    return {};
  }

  @Get('test-guard-exception/:id')
  @UseGuards(ThrowingGuard)
  testGuardException() {
    return {};
  }

  @Get('test-interceptor-instrumentation')
  @UseInterceptors(ExampleInterceptor1, ExampleInterceptor2)
  testInterceptorInstrumentation() {
    return this.appService.testSpan();
  }

  @Get('test-async-interceptor-instrumentation')
  @UseInterceptors(AsyncInterceptor)
  testAsyncInterceptorInstrumentation() {
    return this.appService.testSpan();
  }

  @Get('test-pipe-instrumentation/:id')
  testPipeInstrumentation(@Param('id', ParseIntPipe) id: number) {
    return { value: id };
  }

  @Get('test-exception/:id')
  async testException(@Param('id') id: string) {
    return this.appService.testException(id);
  }

  @Get('test-expected-400-exception/:id')
  async testExpected400Exception(@Param('id') id: string) {
    return this.appService.testExpected400Exception(id);
  }

  @Get('test-expected-500-exception/:id')
  async testExpected500Exception(@Param('id') id: string) {
    return this.appService.testExpected500Exception(id);
  }

  @Get('test-expected-rpc-exception/:id')
  async testExpectedRpcException(@Param('id') id: string) {
    return this.appService.testExpectedRpcException(id);
  }

  @Get('test-span-decorator-async')
  async testSpanDecoratorAsync() {
    return { result: await this.appService.testSpanDecoratorAsync() };
  }

  @Get('test-span-decorator-sync')
  async testSpanDecoratorSync() {
    return { result: await this.appService.testSpanDecoratorSync() };
  }

  @Get('kill-test-cron/:job')
  async killTestCron(@Param('job') job: string) {
    this.appService.killTestCron(job);
  }

  @Get('flush')
  async flush() {
    await Sentry.flush();
  }

  @Get('test-param/:param')
  testParam(@Param('param') param: string) {
    return { param };
  }

  @Get('test-isolation/:id')
  async testIsolation(@Param('id') id: string) {
    Sentry.setTag('isolation-id', id);
    // Lets the concurrent requests of the isolation test overlap.
    await new Promise(resolve => setTimeout(resolve, 200));
    Sentry.captureException(new Error(`Isolated error ${id}`));
    return {};
  }

  // The test runs a server on port 3040 that records the headers of the request.
  @Get('test-outgoing-fetch')
  async testOutgoingFetch() {
    const response = await fetch('http://localhost:3040/outgoing');
    return { status: response.status };
  }

  @Get('test-log')
  testLog() {
    Sentry.logger.info('test-log', { route: 'test-log' });
    return {};
  }

  @Get('example-exception-global-filter')
  async exampleExceptionGlobalFilter() {
    throw new ExampleExceptionGlobalFilter();
  }

  @Get('example-exception-local-filter')
  async exampleExceptionLocalFilter() {
    throw new ExampleExceptionLocalFilter();
  }

  @Get('example-exception-catch-all-filter')
  @UseFilters(ExampleCatchAllFilter)
  async exampleExceptionCatchAllFilter() {
    throw new Error('This is an exception handled by a catch-all filter');
  }

  @Get('example-not-found-catch-all-filter')
  @UseFilters(ExampleCatchAllFilter)
  async exampleNotFoundCatchAllFilter() {
    throw new ExampleStatusError('This is a not found error handled by a catch-all filter', 404);
  }

  @Get('example-not-found-nested-catch-all-filters')
  @UseFilters(ExampleNotFoundFilter)
  async exampleNotFoundNestedCatchAllFilters() {
    throw new Error('This is a not found error handled by nested catch-all filters');
  }

  @Get('example-redirect-catch-all-filter')
  @UseFilters(ExampleCatchAllFilter)
  async exampleRedirectCatchAllFilter() {
    throw new ExampleStatusError('This is a redirect error handled by a catch-all filter', 302);
  }

  @Get('example-exception-capturing-filter')
  @UseFilters(ExampleCapturingFilter)
  async exampleExceptionCapturingFilter() {
    throw new Error('This is an exception captured by a catch-all filter');
  }

  @Get('test-service-use')
  testServiceWithUseMethod() {
    return this.appService.use();
  }

  @Get('test-service-transform')
  testServiceWithTransform() {
    return this.appService.transform();
  }

  @Get('test-service-intercept')
  testServiceWithIntercept() {
    return this.appService.intercept();
  }

  @Get('test-service-canActivate')
  testServiceWithCanActivate() {
    return this.appService.canActivate();
  }

  @Get('test-function-name')
  testFunctionName() {
    return this.appService.getFunctionName();
  }
}
