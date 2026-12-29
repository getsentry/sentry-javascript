import { expect, it } from 'vitest';
import { SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { createRunner } from '../../../runner';
import { getSpanOp } from '../../../spanUtils';

// `Counter` is manually wrapped with `instrumentDurableObjectWithSentry` in a
// separate module (`./counter`), imported into the entry, and re-exported via a
// plain `export { Counter }`. The transform sees only the imported binding, so it
// emits its wrapper behind `_INTERNAL_wrapUnlessInstrumented`, which recognizes
// the hand-wrapped class and hands it straight back. Without that guard the two
// wrappers nest and every storage call reports twice, so the exactly-two span
// assertion below is the real check. The DO stays instrumented via the manual
// wrap, alongside the auto-wrapped default export's child-less transaction.
it('does not double-instrument an imported, already-wrapped Durable Object and still wraps the default export', async ({
  signal,
}) => {
  const runner = createRunner(__dirname).start(signal);

  // The worker and the Durable Object stream from separate isolates, so the two segment spans of
  // the trace arrive in separate envelopes.
  const spansPromise = runner.collectStreamedSpans(
    spansOfTrace => spansOfTrace.filter(span => span.is_segment).length === 2,
  );

  await runner.makeRequest('get', '/increment');

  const spans = await spansPromise;
  const workerSpan = spans.find(span => span.is_segment && !span.parent_span_id);
  const durableObjectSpan = spans.find(span => span.is_segment && span.parent_span_id);

  expect(getSpanOp(workerSpan!)).toBe('http.server');
  expect(workerSpan?.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: 'auto.http.cloudflare' });

  expect(getSpanOp(durableObjectSpan!)).toBe('http.server');
  expect(durableObjectSpan?.attributes[SENTRY_ORIGIN]).toEqual({ type: 'string', value: 'auto.http.cloudflare' });
  expect(durableObjectSpan?.parent_span_id).toBe(workerSpan?.span_id);

  // The `auto.db.cloudflare.durable_object` storage pair (`get` + `put`) is the fingerprint of an
  // instrumented Durable Object. Exactly two of them also rules out a double-wrap.
  expect(
    spans
      .filter(span => span.parent_span_id === durableObjectSpan?.span_id)
      .map(span => ({ name: span.name, op: getSpanOp(span), origin: span.attributes[SENTRY_ORIGIN]?.value })),
  ).toEqual([
    { name: 'durable_object_storage_get', op: 'db', origin: 'auto.db.cloudflare.durable_object' },
    { name: 'durable_object_storage_put', op: 'db', origin: 'auto.db.cloudflare.durable_object' },
  ]);
});
