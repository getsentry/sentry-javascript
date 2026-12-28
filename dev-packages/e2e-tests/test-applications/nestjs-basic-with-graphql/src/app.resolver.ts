import { BadRequestException, UseFilters } from '@nestjs/common';
import { Query, Resolver } from '@nestjs/graphql';
import { ExampleCapturedLoggingFilter, ExampleLoggingFilter } from './example-logging.filter';

@Resolver()
export class AppResolver {
  @Query(() => String)
  test(): string {
    return 'Test endpoint!';
  }

  @Query(() => String)
  error(): string {
    throw new Error('This is an exception!');
  }

  @Query(() => String)
  expectedError(): string {
    throw new BadRequestException('This is an expected exception!');
  }

  @Query(() => String)
  @UseFilters(ExampleLoggingFilter)
  stringError(): string {
    throw 'This is a thrown string';
  }

  @Query(() => String)
  @UseFilters(ExampleCapturedLoggingFilter)
  capturedStringError(): string {
    throw 'This is a captured string';
  }
}
