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

  it("uses React's `ErrorInfo` when nothing else sets the type", () => {
    expectTypeOf(reactErrorHandler()).parameter(1).toEqualTypeOf<ErrorInfo>();
  });

  it('keeps the error info type of a callback annotated with React 18 or 19 `ErrorInfo`', () => {
    type NullableErrorInfo = { componentStack?: string | null };

    expectTypeOf(reactErrorHandler((_error: unknown, _errorInfo: NullableErrorInfo) => {}))
      .parameter(1)
      .toEqualTypeOf<NullableErrorInfo>();
  });
});
