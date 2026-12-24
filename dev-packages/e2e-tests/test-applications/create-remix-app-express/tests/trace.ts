import type { Page } from '@playwright/test';

export async function createTestTrace(page?: Page) {
  const traceId = crypto.randomUUID().replaceAll('-', '');
  const headers = { 'sentry-trace': `${traceId}-1121201211212012-1` };

  // Keep the header off the telemetry proxy: it would trigger browser CORS preflights.
  await page?.route('http://localhost:3030/**', route =>
    route.continue({ headers: { ...route.request().headers(), ...headers } }),
  );

  return { traceId, headers };
}
