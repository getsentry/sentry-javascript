import test, { expect } from '@playwright/test';
import { getRuntime, waitForError } from '@sentry-internal/test-utils';
import { isTurbopackDevMode } from './isDevMode';

// Regression test for https://github.com/getsentry/sentry-javascript/issues/23176
//
// Under `next dev` with Turbopack, server stack frames get their `in_app` classification inverted:
// Turbopack names vendor chunks `node_modules_<pkg>_<hash>.js` (underscores, no `node_modules/`
// segment) and prefixes app modules with `[project]/`. `filenameIsInApp` keys off a literal
// `node_modules/` substring and treats bracket-prefixed paths as internal, so vendor code is
// marked `in_app: true` and the real app crash site is marked `in_app: false`.
test('Turbopack dev: server stack frames are classified in_app correctly', async ({ page }) => {
  test.skip(
    !isTurbopackDevMode,
    'Turbopack chunk naming (node_modules_ / [project]) only occurs in Turbopack dev mode',
  );

  const errorPromise = waitForError('nextjs-16', errorEvent => {
    // In development, the browser reports the same error under a transaction name without the method.
    return (
      errorEvent.transaction === 'GET /bundled-package-error' &&
      !!errorEvent.exception?.values?.some(value => value.value?.includes('Error in a callback of a bundled package'))
    );
  });

  await page.goto('/bundled-package-error');

  const errorEvent = await errorPromise;

  const frames = errorEvent.exception?.values?.flatMap(value => value.stacktrace?.frames ?? []) ?? [];
  expect(frames.length).toBeGreaterThan(0);

  // The crash site is app code: the `prepareRequest` method defined in `app/bundled-package-error/page.tsx`.
  // It must be `in_app` so the issue leads with the real crash frame instead of vendor code.
  const appFrame = frames.find(frame => frame.filename?.includes('bundled-package-error'));
  expect(
    appFrame,
    `expected an app frame for the route file, got: ${JSON.stringify(frames.map(frame => frame.filename))}`,
  ).toBeDefined();
  expect(appFrame?.in_app).toBe(true);

  // Vendor frames must not be `in_app`. This needs a package with source maps, such as `openai`: without them, the
  // frames keep the name of the Turbopack chunk and do not go through the code that this test is for.
  const vendorFrames = frames.filter(frame => frame.filename?.includes('node_modules'));
  const openaiFrame = vendorFrames.find(frame => frame.filename?.includes('/node_modules/openai/'));
  expect(openaiFrame).toBeDefined();
  if (getRuntime() === 'bun') {
    // Next.js reads source maps with `findSourceMap()` from `node:module`, which finds nothing on Bun. It then asks
    // Turbopack, which returns the location of a dependency frame but no code. The lines of the compiled chunk would
    // not match that location.
    expect(openaiFrame?.pre_context).toBeUndefined();
    expect(openaiFrame?.context_line).toBeUndefined();
    expect(openaiFrame?.post_context).toBeUndefined();
  }
  for (const vendorFrame of vendorFrames) {
    expect(vendorFrame.in_app, `vendor frame ${vendorFrame.filename} should not be in_app`).toBe(false);
  }
});
