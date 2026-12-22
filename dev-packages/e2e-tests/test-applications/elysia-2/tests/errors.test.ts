import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, waitForError } from '@sentry-internal/test-utils';

[
  { path: '/status-error', method: 'GET', message: 'Error with 200 status' },
  { path: '/post-error', method: 'POST', message: 'Post error' },
  { path: '/string-error', method: 'GET', message: 'String error message' },
].forEach(({ path, method, message }) => {
  test(`captures ${message}`, async ({ request }) => {
    const errorPromise = waitForError('elysia-2', event => event.exception?.values?.[0]?.value === message);

    await request.fetch(path, { method });
    await request.get('/flush');

    const event = await errorPromise;
    expect(event.transaction).toBe(`${method} ${path}`);
    expect(event.request?.method).toBe(method);
    expect(event.exception?.values).toHaveLength(1);
    expect(event.exception?.values?.[0]?.value).toBe(message);
    expect(event.exception?.values?.[0]?.mechanism?.type).toBe('auto.http.elysia.on_error');
    expect(event.exception?.values?.[0]?.mechanism?.handled).toBe(false);
  });
});

test('preserves a 4xx response and its route name', async ({ request }) => {
  const spansPromise = collectStreamedSpansUntilSegment('elysia-2', 'GET /client-error');

  const response = await request.get('/client-error');
  expect(response.status()).toBe(400);
  expect(await response.json()).toEqual({ error: 'Bad Request' });
  await request.get('/flush');

  const root = (await spansPromise).find(span => span.is_segment)!;
  expect(root.name).toBe('GET /client-error');
  expect(root.attributes['http.route']?.value).toBe('/client-error');
});
