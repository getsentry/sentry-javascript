import { expect, test } from '@playwright/test';
import { waitForError, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { isDevMode } from './isDevMode';
import { isVinext } from './isVinext';

// With `excludeTracing`, Turbopack builds run the SDK with its `defineIntegration` calls rewritten by a loader.
test.describe('with tracing excluded', () => {
  test.skip(process.env.E2E_EXCLUDE_TRACING !== '1' || isDevMode || isVinext, 'Only for the exclude tracing build');

  test('captures a client error', async ({ page }) => {
    const errorPromise = waitForError('nextjs-16', errorEvent => {
      return errorEvent.exception?.values?.[0]?.value === 'click error';
    });

    await page.goto('/click-error');
    await page.click('#error-button');

    const errorEvent = await errorPromise;

    expect(errorEvent.sdk?.integrations).toEqual(expect.arrayContaining(['Dedupe', 'LinkedErrors']));
    expect(errorEvent.sdk?.integrations).not.toContain('BrowserTracing');
  });

  test('captures a server error', async ({ request }) => {
    const errorPromise = waitForError('nextjs-16', errorEvent => {
      return errorEvent.exception?.values?.some(value => value.value === 'route-handler-error') ?? false;
    });

    request.get('/route-handler/456/error').catch(() => {});

    const errorEvent = await errorPromise;

    expect(errorEvent.sdk?.name).toBe('sentry.javascript.nextjs');
  });
});

test.describe('with tracing excluded from the client only', () => {
  test.skip(
    process.env.E2E_EXCLUDE_TRACING !== 'client' || isDevMode || isVinext,
    'Only for the exclude client tracing build',
  );

  test('captures a client error without browserTracingIntegration', async ({ page }) => {
    const errorPromise = waitForError('nextjs-16', errorEvent => {
      return errorEvent.exception?.values?.[0]?.value === 'click error';
    });

    await page.goto('/click-error');
    await page.click('#error-button');

    const errorEvent = await errorPromise;

    expect(errorEvent.sdk?.integrations).toEqual(expect.arrayContaining(['Dedupe', 'LinkedErrors']));
    expect(errorEvent.sdk?.integrations).not.toContain('BrowserTracing');
  });

  test('keeps tracing on the server', async ({ request }) => {
    const spanPromise = waitForStreamedSpan('nextjs-16', span => {
      return span.name === 'GET /route-handler/[xoxo]/node' && span.is_segment;
    });

    await request.get('/route-handler/123/node');

    expect((await spanPromise).status).toBe('ok');
  });
});
