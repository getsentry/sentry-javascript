import { expect, test } from '@playwright/test';
import { getSpanOp, waitForError, waitForStreamedSpan } from '@sentry-internal/test-utils';
import {
  DB_OPERATION_NAME,
  DB_SYSTEM_NAME,
  SENTRY_ENVIRONMENT,
  SENTRY_ORIGIN,
  URL_PATH,
} from '@sentry/conventions/attributes';
import { DB, HTTP_SERVER } from '@sentry/conventions/op';

test('wraps the entrypoint of cloudflare.config.ts with the options of instrument.server.ts', async ({ baseURL }) => {
  const spanPromise = waitForStreamedSpan(
    'cloudflare-vite-plugin-2',
    span => getSpanOp(span) === HTTP_SERVER && span.is_segment && span.attributes[URL_PATH]?.value === '/hello',
  );

  const res = await fetch(`${baseURL}/hello`);
  expect(res.status).toBe(200);

  const span = await spanPromise;

  expect(span.attributes[SENTRY_ORIGIN]?.value).toBe('auto.http.cloudflare');
  expect(span.attributes[SENTRY_ENVIRONMENT]?.value).toBe('qa');
});

test('instruments a Durable Object of the `exports` in cloudflare.config.ts', async ({ baseURL }) => {
  const spanPromise = waitForStreamedSpan(
    'cloudflare-vite-plugin-2',
    span => getSpanOp(span) === DB && span.name === 'durable_object_storage_put',
  );

  const res = await fetch(`${baseURL}/counter`);
  expect(res.status).toBe(200);

  const span = await spanPromise;

  expect(span.attributes[DB_OPERATION_NAME]?.value).toBe('put');
  expect(span.attributes[DB_SYSTEM_NAME]?.value).toBe('cloudflare.durable_object.storage');
  expect(span.attributes[SENTRY_ORIGIN]?.value).toBe('auto.db.cloudflare.durable_object');
  expect(span.attributes[SENTRY_ENVIRONMENT]?.value).toBe('qa');
});

test('sends the Worker name and the compatibility date of cloudflare.config.ts with an error', async ({ baseURL }) => {
  const errorPromise = waitForError(
    'cloudflare-vite-plugin-2',
    event => event.exception?.values?.[0]?.value === 'Error in a cloudflare.config.ts Worker',
  );

  const res = await fetch(`${baseURL}/error`);
  expect(res.status).toBe(500);

  const event = await errorPromise;

  expect(event.exception?.values?.[0]?.mechanism).toEqual({ handled: false, type: 'auto.http.cloudflare' });
  expect(event.server_name).toBe('cloudflare-vite-plugin-2');
  expect(event.contexts?.runtime).toEqual({ name: 'cloudflare', version: '2026-11-01' });
});
