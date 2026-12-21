import { expect, test } from '@playwright/test';
import { existsSync } from 'node:fs';

test.skip(!process.env.E2E_TEST_PAGES_ROUTER, 'Only the Pages Router variant uses it');

test('generates the tunnel route as a Pages API route', () => {
  expect(existsSync('pages/api/sentry-tunnel.js')).toBe(true);
  expect(existsSync('app')).toBe(false);
});

// An `app` directory would make Next.js serve its own 404 page instead.
for (const [description, path] of [
  ['a page that returns `notFound`', '/docs/some-slug/'],
  ['a path without a page', '/docs/a/b/c/'],
]) {
  test(`serves the custom 404 page for ${description}`, async ({ page }) => {
    const response = await page.goto(path!);

    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Custom 404 page' })).toBeVisible();
  });
}
