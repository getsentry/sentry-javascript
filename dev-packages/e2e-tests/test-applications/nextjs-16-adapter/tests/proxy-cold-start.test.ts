import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, waitForStreamedSpan } from '@sentry-internal/test-utils';
import { FAAS_COLDSTART, HTTP_TARGET } from '@sentry/conventions/attributes';

test('marks only the proxy segment that covers the setup of a new instance as a cold start', async ({ request }) => {
  const coldSpansPromise = collectStreamedSpansUntilSegment('nextjs-16-adapter', span => {
    return span.attributes[HTTP_TARGET]?.value === '/api/proxy-cold-start';
  });
  const warmSegmentPromise = waitForStreamedSpan('nextjs-16-adapter', span => {
    return span.is_segment && span.attributes[HTTP_TARGET]?.value === '/api/proxy-cold-start/warm';
  });

  await request.get('/api/proxy-cold-start');
  await request.get('/api/proxy-cold-start/warm');

  const coldSpans = await coldSpansPromise;
  const coldSegment = coldSpans.find(span => span.is_segment)!;
  const registerSpan = coldSpans.find(span => span.attributes['next.span_type']?.value === 'Instrumentation.register');
  const warmSegment = await warmSegmentPromise;

  expect(registerSpan?.is_segment).toBe(false);
  expect(coldSegment.attributes[FAAS_COLDSTART]).toEqual({ value: true, type: 'boolean' });
  expect(warmSegment.attributes[FAAS_COLDSTART]).toBeUndefined();
});
