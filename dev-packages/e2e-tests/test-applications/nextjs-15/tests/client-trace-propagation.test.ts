import { expect, test } from '@playwright/test';
import { URL_PATH } from '@sentry/conventions/attributes';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { parseSemver } from '@sentry/core';

const nextPackageJson = require('next/package.json');
const nextjsVersion = nextPackageJson.version;
const { major, minor } = parseSemver(nextjsVersion);

test('Should propagate traces from server to client in pages router', async ({ page }) => {
  test.skip(
    major === 15 && minor !== undefined && minor < 3,
    'Next.js version does not support clientside instrumentation',
  );

  const requestStart = Number(process.hrtime.bigint());

  const pageloadSpanPromise = waitForStreamedSpan('nextjs-15', span => {
    return (
      span.name === '/[locale]/pages-router-client-trace-propagation' &&
      getSpanOp(span) === 'pageload' &&
      span.attributes[URL_PATH]?.value === '/123/pages-router-client-trace-propagation' &&
      span.is_segment
    );
  });

  await page.goto(`/123/pages-router-client-trace-propagation`);

  const serverTrace = await page.locator('meta[name="sentry-trace"]').first().getAttribute('content');
  const serverTraceId = serverTrace?.split('-')[0];
  const serverSpan = await waitForStreamedSpan(
    'nextjs-15',
    span =>
      span.name === 'GET /[locale]/pages-router-client-trace-propagation' &&
      span.is_segment &&
      span.trace_id === serverTraceId,
    requestStart,
  );
  const pageloadSpan = await pageloadSpanPromise;

  expect(serverSpan.trace_id).toBeDefined();
  expect(pageloadSpan.trace_id).toBe(serverSpan.trace_id);

  await test.step('release was successfully injected on the serverside', () => {
    // Release as defined in next.config.js
    expect(serverSpan.attributes['sentry.release']?.value).toBe('foobar123');
  });

  await test.step('release was successfully injected on the clientside', () => {
    // Release as defined in next.config.js
    expect(pageloadSpan.attributes['sentry.release']?.value).toBe('foobar123');
  });
});
