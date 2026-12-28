import {
  DB_OPERATION_NAME,
  DB_SYSTEM_NAME,
  SENTRY_SEGMENT_NAME_SOURCE,
  URL_PATH,
} from '@sentry/conventions/attributes';
import { DB, HTTP_SERVER } from '@sentry/conventions/op';
import { expect, it } from 'vitest';
import { createRunner } from '../../../runner';
import { getSpanOp } from '../../../spanUtils';

// Keep this the only test of the suite, with one request. An async context that an earlier request set up in the
// isolate can hide a missing context in the Durable Object.
it('sends the segment spans of the Worker and the Durable Object, with storage spans as children', async ({
  signal,
}) => {
  const runner = createRunner(__dirname).start(signal);
  const spansPromise = runner.collectStreamedSpans(
    spans =>
      spans.filter(span => span.is_segment).length === 2 && spans.filter(span => getSpanOp(span) === DB).length === 2,
  );

  const response = await runner.makeRequest<string>('get', '/worker');
  expect(response).toBe('test-value');

  const spans = await spansPromise;
  const workerSpan = spans.find(span => span.is_segment && span.attributes[URL_PATH]?.value === '/worker');
  const durableObjectSpan = spans.find(span => span.is_segment && span.attributes[URL_PATH]?.value === '/storage');

  expect(getSpanOp(workerSpan!)).toBe(HTTP_SERVER);
  expect(workerSpan?.name).toBe('GET');
  expect(workerSpan?.attributes[SENTRY_SEGMENT_NAME_SOURCE]?.value).toBe('url');

  expect(getSpanOp(durableObjectSpan!)).toBe(HTTP_SERVER);
  expect(durableObjectSpan?.name).toBe('GET');
  expect(durableObjectSpan?.attributes[SENTRY_SEGMENT_NAME_SOURCE]?.value).toBe('url');

  const storageSpans = spans
    .filter(span => getSpanOp(span) === DB)
    .sort((a, b) => a.start_timestamp - b.start_timestamp);

  expect(
    storageSpans.map(span => ({
      name: span.name,
      parent: span.parent_span_id,
      system: span.attributes[DB_SYSTEM_NAME]?.value,
      operation: span.attributes[DB_OPERATION_NAME]?.value,
    })),
  ).toEqual([
    {
      name: 'durable_object_storage_put',
      parent: durableObjectSpan?.span_id,
      system: 'cloudflare.durable_object.storage',
      operation: 'put',
    },
    {
      name: 'durable_object_storage_get',
      parent: durableObjectSpan?.span_id,
      system: 'cloudflare.durable_object.storage',
      operation: 'get',
    },
  ]);
});
