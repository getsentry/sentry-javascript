import type { Component, ErrorInfo } from 'react';
import { describe, expectTypeOf, it } from 'vitest';
import { reactErrorHandler } from '../src/error';

// Copies of the root options of `@types/react-dom` 18 and 19, which is not a dependency.
// This file is checked with `exactOptionalPropertyTypes`, see `tsconfig.test-d.json`.
type CreateRoot = (options: {
  onCaughtError?: (
    error: unknown,
    errorInfo: { componentStack?: string | undefined; errorBoundary?: Component<unknown> | undefined },
  ) => void;
  onUncaughtError?: (error: unknown, errorInfo: { componentStack?: string | undefined }) => void;
  onRecoverableError?: (error: unknown, errorInfo: { componentStack?: string; digest?: string }) => void;
}) => void;

describe('reactErrorHandler', () => {
  it('is accepted by each root error option', () => {
    expectTypeOf<CreateRoot>().toBeCallableWith({
      onCaughtError: reactErrorHandler(),
      onUncaughtError: reactErrorHandler(),
      onRecoverableError: reactErrorHandler(),
    });
  });

  it('gives the callback the error info type of the root option', () => {
    expectTypeOf<CreateRoot>().toBeCallableWith({
      onCaughtError: reactErrorHandler((_error, errorInfo) => {
        expectTypeOf(errorInfo.errorBoundary).toEqualTypeOf<Component<unknown> | undefined>();
      }),
      onRecoverableError: reactErrorHandler((_error, errorInfo) => {
        expectTypeOf(errorInfo.digest).toEqualTypeOf<string | undefined>();
      }),
    });
  });

  it("uses React's `ErrorInfo` when nothing else sets the type", () => {
    expectTypeOf(reactErrorHandler()).parameter(1).toEqualTypeOf<ErrorInfo>();
  });

  it('keeps the error info type of an annotated callback', () => {
    expectTypeOf(reactErrorHandler((_error: unknown, _errorInfo: ErrorInfo) => {}))
      .parameter(1)
      .toEqualTypeOf<ErrorInfo>();

    // `ErrorInfo` of `@types/react` 18 and 19
    type NullableErrorInfo = { componentStack?: string | null };
    expectTypeOf(reactErrorHandler((_error: unknown, _errorInfo: NullableErrorInfo) => {}))
      .parameter(1)
      .toEqualTypeOf<NullableErrorInfo>();
  });
});
