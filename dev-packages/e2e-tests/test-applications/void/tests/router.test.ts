import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { SENTRY_ORIGIN, SENTRY_SEGMENT_NAME_SOURCE, URL_PATH, URL_TEMPLATE } from '@sentry/conventions/attributes';
import { HTTP_CLIENT, HTTP_SERVER, NAVIGATION, PAGELOAD } from '@sentry/conventions/op';
import { APP_NAME } from './constants';

function waitForNavigation(path: string) {
  return collectStreamedSpansUntilSegment(
    APP_NAME,
    segment => getSpanOp(segment) === NAVIGATION && segment.attributes[URL_PATH]?.value === path,
  );
}

test('names the pageload after the page', async ({ page }) => {
  const pageloadPromise = waitForStreamedSpan(APP_NAME, span => span.is_segment && getSpanOp(span) === PAGELOAD);

  await page.goto('/users/42');

  const pageload = await pageloadPromise;
  expect(pageload.name).toBe('/users/[id]');
  expect(pageload.attributes[SENTRY_ORIGIN]?.value).toBe('auto.pageload.void');
  expect(pageload.attributes[SENTRY_SEGMENT_NAME_SOURCE]?.value).toBe('route');
  expect(pageload.attributes[URL_TEMPLATE]?.value).toBe('/users/[id]');
  expect(pageload.attributes['url.path.parameter.id']?.value).toBe('42');
});

test('connects the page data request to the navigation', async ({ page }) => {
  await page.goto('/');

  const navigationPromise = waitForNavigation('/users/42');
  const serverPromise = waitForStreamedSpan(
    APP_NAME,
    span => getSpanOp(span) === HTTP_SERVER && span.attributes[URL_PATH]?.value === '/users/42',
  );
  await page.getByText('User').click();
  await expect(page.getByText('User 42')).toBeVisible();

  const spans = await navigationPromise;
  const navigation = spans.find(span => getSpanOp(span) === NAVIGATION)!;
  expect(navigation.name).toBe('/users/[id]');
  expect(navigation.attributes[SENTRY_ORIGIN]?.value).toBe('auto.navigation.void');

  const request = spans.find(span => getSpanOp(span) === HTTP_CLIENT && span.trace_id === navigation.trace_id);
  expect(request?.parent_span_id).toBe(navigation.span_id);
  expect((await serverPromise).parent_span_id).toBe(request?.span_id);

  const backPromise = waitForNavigation('/');
  await page.goBack();
  await expect(page.getByText('Page')).toBeVisible();

  const backSpans = await backPromise;
  const back = backSpans.filter(span => getSpanOp(span) === NAVIGATION && span.trace_id !== navigation.trace_id);
  expect(back.map(span => span.name)).toEqual(['/']);
  expect(
    backSpans.find(span => getSpanOp(span) === HTTP_CLIENT && span.trace_id === back[0]!.trace_id)?.parent_span_id,
  ).toBe(back[0]!.span_id);
});

test('names a navigation after the page that a redirect leads to', async ({ page }) => {
  await page.goto('/');

  const navigationPromise = waitForNavigation('/users/42');
  await page.getByText('Moved').click();
  await expect(page.getByText('User 42')).toBeVisible();

  const spans = await navigationPromise;
  expect(spans.filter(span => getSpanOp(span) === NAVIGATION).map(span => span.name)).toEqual(['/users/[id]']);
});
