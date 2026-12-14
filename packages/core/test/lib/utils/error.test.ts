import { describe, expect, it } from 'vitest';
import { SentryError } from '../../../src/utils/error';

describe('SentryError', () => {
  it('is an Error with the given message', () => {
    const error = new SentryError('Invalid Sentry Dsn: https://example.com');

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Invalid Sentry Dsn: https://example.com');
  });

  it('defaults logLevel to warn', () => {
    const error = new SentryError('Invalid Sentry Dsn: https://example.com');

    expect(error.logLevel).toBe('warn');
  });

  it('uses the given logLevel', () => {
    const error = new SentryError('Transport failed to send event', 'error');

    expect(error.logLevel).toBe('error');
  });
});
