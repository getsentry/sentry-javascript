import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem } from '@sentry-internal/test-utils';
import { isDevMode } from './isDevMode';
import { RUNTIME } from './runtime';

test.skip(RUNTIME !== 'node', 'Only the build for Node acts as a Vercel build');
test.skip(isDevMode, 'nuxt dev is no Vercel build');

function waitForCheckIn(monitorSlug: string, status: string): ReturnType<typeof waitForEnvelopeItem> {
  return waitForEnvelopeItem('nuxt-4', envelope => {
    const item = envelope[1] as { monitor_slug?: string; status?: string };
    return envelope[0].type === 'check_in' && item.monitor_slug === monitorSlug && item.status === status;
  });
}

test('sends an in_progress and an ok check-in for a cron job of the Nitro config', async ({ request }) => {
  const inProgressPromise = waitForCheckIn('/api/cron-nitro-config', 'in_progress');
  const okPromise = waitForCheckIn('/api/cron-nitro-config', 'ok');

  const response = await request.get('/api/cron-nitro-config', { headers: { 'User-Agent': 'vercel-cron/1.0' } });
  expect(response.status()).toBe(200);

  const [inProgress, ok] = await Promise.all([inProgressPromise, okPromise]);

  // Not exact, because CI also adds a `release`.
  expect(ok[1]).toEqual(
    expect.objectContaining({
      check_in_id: (inProgress[1] as { check_in_id: string }).check_in_id,
      monitor_slug: '/api/cron-nitro-config',
      status: 'ok',
      environment: 'production',
      duration: expect.any(Number),
      monitor_config: { schedule: { type: 'crontab', value: '15 * * * *' }, max_runtime: 720 },
      contexts: { trace: { trace_id: expect.any(String), span_id: expect.any(String) } },
    }),
  );
});
