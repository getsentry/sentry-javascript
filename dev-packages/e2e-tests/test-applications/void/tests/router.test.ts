import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';
import {
  collectStreamedSpansUntilSegment,
  getSpanOp,
  waitForError,
  waitForStreamedSpan,
} from '@sentry-internal/test-utils';
import {
  SENTRY_ORIGIN,
  SENTRY_SEGMENT_NAME_SOURCE,
  URL_PATH,
  URL_PATH_PARAMETER_KEY_BASE,
  URL_TEMPLATE,
} from '@sentry/conventions/attributes';
import { HTTP_CLIENT, HTTP_SERVER, NAVIGATION, PAGELOAD } from '@sentry/conventions/op';
import { APP_NAME, RUNTIME } from './constants';

type Spans = Awaited<ReturnType<typeof collectStreamedSpansUntilSegment>>;

function waitForNavigation(path: string): Promise<Spans> {
  return collectStreamedSpansUntilSegment(
    APP_NAME,
    segment => getSpanOp(segment) === NAVIGATION && segment.attributes[URL_PATH]?.value === path,
  );
}

function getNavigations(spans: Spans): Spans {
  return spans.filter(span => getSpanOp(span) === NAVIGATION);
}

function getRequest(spans: Spans, navigation: Spans[number]): Spans[number] | undefined {
  return spans.find(span => getSpanOp(span) === HTTP_CLIENT && span.parent_span_id === navigation.span_id);
}

/** Resolves with the names of all navigations as soon as each expected name is there. */
async function getNavigationNames(expected: string[]): Promise<string[]> {
  const names: string[] = [];
  const missing = [...expected];
  await waitForStreamedSpan(APP_NAME, span => {
    if (getSpanOp(span) === NAVIGATION) {
      names.push(span.name);
      if (missing.includes(span.name)) {
        missing.splice(missing.indexOf(span.name), 1);
      }
    }
    return missing.length === 0;
  });
  // The spans of different traces can arrive in any order.
  return names.sort();
}

function clickLink(page: Page, name: string): Promise<void> {
  return page.getByRole('link', { name, exact: true }).click();
}

test('names the pageload after the page', async ({ page }) => {
  const pageloadPromise = waitForStreamedSpan(APP_NAME, span => span.is_segment && getSpanOp(span) === PAGELOAD);

  await page.goto('/users/42');

  const pageload = await pageloadPromise;
  expect(pageload.name).toBe('/users/[id]');
  expect(pageload.attributes[SENTRY_ORIGIN]?.value).toBe('auto.pageload.void');
  expect(pageload.attributes[SENTRY_SEGMENT_NAME_SOURCE]?.value).toBe('route');
  expect(pageload.attributes[URL_TEMPLATE]?.value).toBe('/users/[id]');
  expect(pageload.attributes[`${URL_PATH_PARAMETER_KEY_BASE}.id`]?.value).toBe('42');
});

test('connects the page data request to the navigation', async ({ page }) => {
  await page.goto('/');

  const navigationPromise = waitForNavigation('/users/42');
  const serverPromise = waitForStreamedSpan(
    APP_NAME,
    span => getSpanOp(span) === HTTP_SERVER && span.attributes[URL_PATH]?.value === '/users/42',
  );
  await clickLink(page, 'User');
  await expect(page.getByText('User 42')).toBeVisible();

  const spans = await navigationPromise;
  const navigation = getNavigations(spans)[0]!;
  expect(navigation.name).toBe('/users/[id]');
  expect(navigation.attributes[SENTRY_ORIGIN]?.value).toBe('auto.navigation.void');
  expect((await serverPromise).parent_span_id).toBe(getRequest(spans, navigation)?.span_id);
});

test('sends one navigation for each history change', async ({ page }) => {
  await page.goto('/');

  const spansPromise = waitForNavigation('/');
  const names = ['/', '/slow', '/users/[id]'];
  const namesPromise = getNavigationNames(names);
  // The promise of this visit settles before Void changes the history.
  await page.getByRole('button', { name: 'Visit' }).click();
  await expect(page.getByText('User 42')).toBeVisible();
  const slowRequest = page.waitForRequest('**/slow');
  await clickLink(page, 'Slow');
  await slowRequest;
  await page.goBack();
  await expect(page.getByText('Page', { exact: true })).toBeVisible();

  expect(await namesPromise).toEqual(names);
  const spans = await spansPromise;
  expect(getRequest(spans, getNavigations(spans)[0]!)).toBeDefined();
});

test('uses the page that a redirect leads to, and waits for the user to leave it', async ({ page }) => {
  await page.goto('/');

  const names = ['/unsaved', '/users/[id]'];
  const namesPromise = getNavigationNames(names);
  const redirectPromise = waitForNavigation('/unsaved');
  await clickLink(page, 'Moved');
  await expect(page.getByText('Unsaved changes')).toBeVisible();
  await redirectPromise;

  const navigationPromise = waitForNavigation('/users/42');
  const errorPromise = waitForError(APP_NAME, event => event.exception?.values?.[0]?.value === 'Unsaved page error');
  await clickLink(page, 'User');
  await expect(page.getByRole('button', { name: 'Leave' })).toBeVisible();
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('Unsaved page error');
    });
  });
  expect((await errorPromise).transaction).toBe('/unsaved');

  await page.getByRole('button', { name: 'Leave' }).click();
  await expect(page.getByText('User 42')).toBeVisible();

  const spans = await navigationPromise;
  expect(getRequest(spans, getNavigations(spans)[0]!)).toBeDefined();
  expect(await namesPromise).toEqual(names);
});

test('uses the current page when a redirect leads back to it', async ({ page }) => {
  await page.goto('/users/42');

  const navigationPromise = waitForNavigation('/users/42');
  await clickLink(page, 'Moved to user');

  expect(getNavigations(await navigationPromise)[0]!.name).toBe('/users/[id]');
});

test('sends one navigation when Back leads to a redirect', async ({ page, context, baseURL }) => {
  await page.goto('/private');

  const names = ['/', '/users/[id]', '/users/[id]'];
  const namesPromise = getNavigationNames(names);
  await clickLink(page, 'User');
  await expect(page.getByText('User 42')).toBeVisible();
  await context.addCookies([{ name: 'expired', value: '1', url: baseURL! }]);
  await page.goBack();
  await expect(page.getByText('Page', { exact: true })).toBeVisible();

  // The next page then needs no request, so its navigation starts with the history change.
  const prefetchPromise = page.waitForResponse('**/users/42');
  await page.getByRole('link', { name: 'Prefetched user' }).hover();
  await prefetchPromise;
  await clickLink(page, 'Prefetched user');
  await expect(page.getByText('User 42')).toBeVisible();

  expect(await namesPromise).toEqual(names);
});

test('keeps the page of the navigation when the app changes the query of the current page', async ({ page }) => {
  await page.goto('/');

  const navigationPromise = waitForNavigation('/slow');
  const slowRequest = page.waitForRequest('**/slow');
  await clickLink(page, 'Slow');
  await slowRequest;
  await page.evaluate(() => history.replaceState(history.state, '', '?tab=1'));

  const spans = await navigationPromise;
  expect(getRequest(spans, getNavigations(spans)[0]!)).toBeDefined();
});

test('connects the page data request when only the server knows the page of the link', async ({ page }) => {
  await page.goto('/');

  const navigationPromise = waitForNavigation('/users/42');
  const serverPromise = waitForStreamedSpan(
    APP_NAME,
    span => getSpanOp(span) === HTTP_SERVER && span.attributes[URL_PATH]?.value === '/old-user',
  );
  await clickLink(page, 'Old user');

  const navigation = getNavigations(await navigationPromise)[0]!;
  expect(navigation.name).toBe('/users/[id]');
  expect((await serverPromise).trace_id).toBe(navigation.trace_id);
});

test('connects the data file of a prerendered page to the navigation', async ({ page }) => {
  test.skip(RUNTIME !== 'cloudflare', 'Only the Cloudflare build has a prerendered page');
  await page.goto('/');

  const navigationPromise = waitForNavigation('/static');
  await clickLink(page, 'Static');

  const spans = await navigationPromise;
  expect(getRequest(spans, getNavigations(spans)[0]!)).toBeDefined();
});
