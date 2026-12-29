import { expect, test } from '@playwright/test';
import { getSpanOp, waitForError, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { isDevMode } from './isDevMode';
import { waitForHydration } from './waitForHydration';

test.describe('environment detection', async () => {
  test('sets correct environment for client-side errors', async ({ page }) => {
    const errorPromise = waitForError('nuxt-4', async errorEvent => {
      return errorEvent?.exception?.values?.[0]?.value === 'Error thrown from Nuxt-4 E2E test app';
    });

    await page.goto(`/client-error`);
    await waitForHydration(page);
    await page.locator('#errorBtn').click();

    const error = await errorPromise;

    if (isDevMode) {
      expect(error.environment).toBe('development');
    } else {
      expect(error.environment).toBe('production');
    }
  });

  test('sets correct environment for client-side spans', async ({ page }) => {
    const pageloadSpanPromise = waitForStreamedSpan('nuxt-4', span => {
      return span.is_segment && span.name === '/test-param/:param()';
    });

    await page.goto(`/test-param/1234`);

    const pageloadSpan = await pageloadSpanPromise;

    if (isDevMode) {
      expect(pageloadSpan.attributes['sentry.environment']?.value).toBe('development');
    } else {
      expect(pageloadSpan.attributes['sentry.environment']?.value).toBe('production');
    }
  });

  test('sets correct environment for server-side errors', async ({ page }) => {
    const errorPromise = waitForError('nuxt-4', async errorEvent => {
      return (
        errorEvent?.exception?.values?.[0]?.value === 'Nuxt 4 Server error' &&
        errorEvent.request?.url?.endsWith('/api/server-error') === true
      );
    });

    await page.goto(`/fetch-server-routes`);
    await waitForHydration(page);
    await page.getByText('Fetch Server API Error', { exact: true }).click();

    const error = await errorPromise;

    expect(error.transaction).toBe('GET /api/server-error');

    if (isDevMode) {
      expect(error.environment).toBe('development');
    } else {
      expect(error.environment).toBe('production');
    }
  });

  test('sets correct environment for server-side spans', async ({ page }) => {
    const serverSpanPromise = waitForStreamedSpan('nuxt-4', span => {
      // After the pageload span ended, the browser's `http.client` span is a segment with the same path.
      return (
        span.is_segment &&
        getSpanOp(span) === 'http.server' &&
        span.attributes['url.path']?.value === '/api/nitro-fetch'
      );
    });

    await page.goto(`/fetch-server-routes`);
    await waitForHydration(page);
    await page.getByText('Fetch Nitro $fetch', { exact: true }).click();

    const serverSpan = await serverSpanPromise;

    if (isDevMode) {
      expect(serverSpan.attributes['sentry.environment']?.value).toBe('development');
    } else {
      expect(serverSpan.attributes['sentry.environment']?.value).toBe('production');
    }
  });
});
