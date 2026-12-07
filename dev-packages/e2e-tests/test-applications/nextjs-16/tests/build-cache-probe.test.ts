import { expect, test } from '@playwright/test';

test('loads the changed SDK after restoring the compiler cache', async ({ page }) => {
  await page.goto('/pageload-tracing');

  await expect
    .poll(() => page.evaluate(() => Reflect.get(globalThis, '_sentryBuildCacheProbe')))
    .toBe('cache-retest-2026-12-07');
});
