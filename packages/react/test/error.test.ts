import * as SentryBrowser from '@sentry/browser';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reactErrorHandler } from '../src/error';

describe('reactErrorHandler', () => {
  const captureException = vi.spyOn(SentryBrowser, 'captureException');

  beforeEach(() => {
    captureException.mockClear();
  });

  it('captures errors as unhandled when no callback is provided', () => {
    const error = new Error('test error');
    const errorInfo = { componentStack: 'component stack' };

    const handler = reactErrorHandler();

    handler(error, errorInfo);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      mechanism: { handled: false, type: 'auto.function.react.error_handler' },
    });
  });

  it('captures errors as handled when a callback is provided', () => {
    captureException.mockReturnValueOnce('custom-event-id');

    const error = new Error('test error');
    const errorInfo = { componentStack: 'component stack' };

    const callback = vi.fn();
    const handler = reactErrorHandler(callback);

    handler(error, errorInfo);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      mechanism: { handled: true, type: 'auto.function.react.error_handler' },
    });

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(error, errorInfo, 'custom-event-id');
  });

  it.each([
    ['undefined', { componentStack: undefined }],
    ['null', { componentStack: null }],
    ['missing', {}],
  ])('does not link a cause when the component stack is %s', (_, errorInfo) => {
    const error: Error & { cause?: unknown } = new Error('test error');
    const callback = vi.fn();

    reactErrorHandler(callback)(error, errorInfo);

    expect(error.cause).toBeUndefined();
    expect(captureException).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith(error, errorInfo, expect.any(String));
  });

  it('links the component stack as the cause and passes the digest to the callback', () => {
    const error: Error & { cause?: unknown } = new Error('test error');
    const errorInfo = { componentStack: 'component stack', digest: 'digest' };
    const callback = vi.fn();

    reactErrorHandler(callback)(error, errorInfo);

    expect(error.cause).toBeInstanceOf(Error);
    expect((error.cause as Error).stack).toBe('component stack');
    expect(callback).toHaveBeenCalledWith(error, errorInfo, expect.any(String));
  });
});
