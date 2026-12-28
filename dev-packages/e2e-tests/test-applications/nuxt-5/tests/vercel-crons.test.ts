import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem } from '@sentry-internal/test-utils';
import { isDevMode } from './isDevMode';
import { isViteServer, NITRO_ONLY } from './isViteServer';
import { RUNTIME } from './runtime';

test.skip(RUNTIME !== 'node', 'Only the build for Node acts as a Vercel build');
test.skip(isViteServer, NITRO_ONLY);
test.skip(isDevMode, 'nuxt dev is no Vercel build');

function waitForCheckIn(monitorSlug: string, status: string): ReturnType<typeof waitForEnvelopeItem> {
  return waitForEnvelopeItem('nuxt-5', envelope => {
    const item = envelope[1] as { monitor_slug?: string; status?: string };
    return envelope[0].type === 'check_in' && item.monitor_slug === monitorSlug && item.status === status;
  });
}

[
  { path: '/api/cron', schedule: '0 * * * *', responseStatus: 200, checkInStatus: 'ok' },
  { path: '/api/cron-error', schedule: '30 * * * *', responseStatus: 500, checkInStatus: 'error' },
  { path: '/api/cron-nitro-config', schedule: '15 * * * *', responseStatus: 200, checkInStatus: 'ok' },
].forEach(({ path, schedule, responseStatus, checkInStatus }) => {
  test(`sends an in_progress and an ${checkInStatus} check-in for ${path}`, async ({ request }) => {
    const inProgressPromise = waitForCheckIn(path, 'in_progress');
    const finishedPromise = waitForCheckIn(path, checkInStatus);

    const response = await request.get(path, { headers: { 'User-Agent': 'vercel-cron/1.0' } });
    expect(response.status()).toBe(responseStatus);

    const [inProgress, finished] = await Promise.all([inProgressPromise, finishedPromise]);

    // Not exact, because CI also adds a `release`.
    expect(finished[1]).toEqual(
      expect.objectContaining({
        check_in_id: (inProgress[1] as { check_in_id: string }).check_in_id,
        monitor_slug: path,
        status: checkInStatus,
        environment: 'production',
        duration: expect.any(Number),
        monitor_config: { schedule: { type: 'crontab', value: schedule }, max_runtime: 720 },
        contexts: { trace: { trace_id: expect.any(String), span_id: expect.any(String) } },
      }),
    );
  });
});
