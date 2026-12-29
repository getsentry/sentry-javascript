import { Controller, Get, IntrinsicException, Param } from '@nestjs/common';
import { AppService } from './app.service';

// A minifier renames classes, so the SDK must not depend on the name of `IntrinsicException`.
Object.defineProperty(IntrinsicException, 'name', { value: 'a' });

class ExpectedIntrinsicException extends IntrinsicException {}

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('test-transaction')
  testTransaction() {
    return this.appService.testTransaction();
  }

  @Get('test-exception/:id')
  async testException(@Param('id') id: string) {
    return this.appService.testException(id);
  }

  @Get('test-intrinsic-exception')
  testIntrinsicException() {
    throw new ExpectedIntrinsicException('Expected intrinsic exception');
  }
}
