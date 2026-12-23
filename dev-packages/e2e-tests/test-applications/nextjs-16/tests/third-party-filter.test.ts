import test, { expect } from '@playwright/test';
import { waitForError } from '@sentry-internal/test-utils';
import { isDevMode } from './isDevMode';
import { isVinext } from './isVinext';

const isWebpackDev = process.env.TEST_ENV === 'development-webpack';

test('First-party error with React frames should not be tagged as third-party code', async ({ page }) => {
  test.skip(isVinext, 'vinext runs no Sentry build plugin, so the filter has no module metadata of first-party frames');
  test.skip(isWebpackDev, 'Only relevant for Turbopack builds');

  const errorPromise = waitForError('nextjs-16', errorEvent => {
    return errorEvent?.exception?.values?.some(value => value.value === 'first-party-error') ?? false;
  });

  await page.goto('/third-party-filter');
  await page.waitForFunction(() => '__SENTRY__' in window);
  await page.locator('#first-party-error-btn').click();

  const errorEvent = await errorPromise;

  expect(errorEvent.exception?.values?.[0]?.value).toBe('first-party-error');

  // In production, TEST_ENV=production is shared by both turbopack and webpack variants.
  // Only assert when the build is actually turbopack.
  if (errorEvent.tags?.turbopack) {
    // By default, the integration uses `apply-tag-if-contains-third-party-frames` which tags errors
    // if ANY frame is third-party. This error is thrown inside a React onClick handler,
    // so the stack trace contains React frames from node_modules. These must NOT be
    // treated as third-party — the module metadata injection must cover node_modules too
    // (matching the webpack plugin's behavior).
    expect(errorEvent.tags?.third_party_code).toBeUndefined();
  }
});

test('retains application errors with dependency frames when dependency metadata is excluded', async ({ page }) => {
  test.skip(process.env.NEXT_PUBLIC_EXCLUDE_APPLICATION_KEY_DEPENDENCIES !== '1');

  const errorPromise = waitForError('nextjs-16', event => {
    return event.exception?.values?.some(value => value.value === 'application-key-dependency-error') ?? false;
  });

  await page.goto('/third-party-filter');
  await page.waitForFunction(() => '__SENTRY__' in window);
  await page.locator('#dependency-error-btn').click();

  const event = await errorPromise;
  const exception = event.exception?.values?.[0];
  expect(exception?.value).toBe('application-key-dependency-error');
  expect(exception?.mechanism).toEqual({ handled: true, type: 'generic' });
  expect(event.tags?.third_party_code).toBeUndefined();
  expect(event.tags?.turbopack).toBe(true);
  expect(new Set(exception?.stacktrace?.frames?.map(frame => frame.filename)).size).toBeGreaterThan(1);
});

test('classifies dependency-only errors according to dependency metadata inclusion', async ({ page }) => {
  test.skip(isVinext || isDevMode, 'Checks dependency-only chunks in production Next.js builds');

  const errorPromise = waitForError('nextjs-16', event => {
    return event.exception?.values?.some(value => value.value === 'application-key-dependency-only-error') ?? false;
  });

  await page.goto('/third-party-filter');
  await page.waitForFunction(() => '__SENTRY__' in window);
  await page.locator('#dependency-only-error-btn').click();

  const event = await errorPromise;
  const frames = event.exception?.values?.[0]?.stacktrace?.frames;
  expect(frames).toHaveLength(1);

  const filename = frames![0]!.filename;
  const chunkResponse = await page.request.get(filename!.replace('app://', ''));
  expect(await chunkResponse.text()).toContain('application-key-dependency-only-error');
  expect(event.tags?.third_party_code).toBe(
    process.env.NEXT_PUBLIC_EXCLUDE_APPLICATION_KEY_DEPENDENCIES === '1' ? true : undefined,
  );
});

test('Turbopack runtime frames are not in_app and not third-party code', async ({ page }) => {
  test.skip(isVinext || isWebpackDev, 'Only relevant for Turbopack builds');

  const errorPromise = waitForError('nextjs-16', event => {
    return event.exception?.values?.some(value => value.value === 'module-evaluation-error') ?? false;
  });

  await page.goto('/third-party-filter/module-evaluation-error');

  const event = await errorPromise;
  // TEST_ENV=production is shared by the Turbopack and webpack variants.
  test.skip(!event.tags?.turbopack, 'Only relevant for Turbopack builds');

  const frames = event.exception?.values?.[0]?.stacktrace?.frames ?? [];
  const runtimeFrames = frames.filter(frame => frame.filename?.includes('/_next/static/chunks/turbopack-'));

  expect(runtimeFrames.length).toBeGreaterThan(0);
  expect(runtimeFrames.filter(frame => frame.in_app !== false)).toEqual([]);
  expect(frames.at(-1)?.in_app).toBe(true);
  expect(event.tags?.third_party_code).toBeUndefined();
});
