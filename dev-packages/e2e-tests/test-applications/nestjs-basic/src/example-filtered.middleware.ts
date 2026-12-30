import { Injectable, NestMiddleware, UseFilters } from '@nestjs/common';
import { ExampleExceptionLocalFilter } from './example-local-filter.exception';
import { ExampleLocalFilter } from './example-local.filter';

@Injectable()
export class ExampleFilteredMiddleware implements NestMiddleware {
  @UseFilters(new ExampleLocalFilter())
  use() {
    throw new ExampleExceptionLocalFilter();
  }
}
