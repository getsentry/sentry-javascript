import { afterEach, expect, it, vi } from 'vitest';
import { captureUnderscoreErrorException } from '../../../src/common/server/pages-router-instrumentation/_error';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('flushes an error that was already captured, even if its event ID is unknown', async () => {
  const waitUntil = vi.fn();
  vi.stubGlobal(Symbol.for('__cloudflare-context__'), { ctx: { waitUntil } });
  const err = Object.assign(new Error('Already captured'), { __sentry_captured__: true });

  const eventId = await captureUnderscoreErrorException({ err, pathname: '/test', statusCode: 500 });

  expect(eventId).toBeUndefined();
  expect(waitUntil).toHaveBeenCalledTimes(1);
});
