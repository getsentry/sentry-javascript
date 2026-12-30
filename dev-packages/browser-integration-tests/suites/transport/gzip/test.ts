import { expect } from '@playwright/test';
import type { Event } from '@sentry/core';
import { sentryTest } from '../../../utils/fixtures';
import { envelopeRequestParser, waitForErrorRequestOnUrl } from '../../../utils/helpers';

sentryTest('sends gzipped envelopes when `compression` is gzip', async ({ getLocalTestUrl, page }) => {
  const url = await getLocalTestUrl({ testDir: __dirname });
  const request = await waitForErrorRequestOnUrl(page, url);

  expect(request.headers()['content-encoding']).toBe('gzip');
  expect(envelopeRequestParser<Event>(request).exception?.values?.[0]?.value).toBe('gzipped error');
});
