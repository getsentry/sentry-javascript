import { SENTRY_SEGMENT_NAME_SOURCE, SENTRY_OP } from '@sentry/conventions/attributes';
import { SentrySpan, spanToStaticSpanJSON } from '@sentry/core';
import { describe, expect, it } from 'vitest';
import { createLiveRootSpanAdapter } from '../../src/common/utils/liveRootSpanAdapter';

describe('createLiveRootSpanAdapter', () => {
  it('exposes the live span attributes, name and op', () => {
    const span = new SentrySpan({ name: 'original', attributes: { foo: 'bar' } });
    const adapter = createLiveRootSpanAdapter(span);

    expect(adapter.getName()).toBe('original');
    expect(adapter.getAttributes().foo).toBe('bar');

    adapter.setAttribute('foo', 'baz');
    expect(adapter.getAttributes().foo).toBe('baz');
    expect(spanToStaticSpanJSON(span).data.foo).toBe('baz');

    adapter.setOp('http.server');
    expect(spanToStaticSpanJSON(span).data[SENTRY_OP]).toBe('http.server');
  });

  it('renames the span without stamping source=custom (preserves an existing source)', () => {
    const span = new SentrySpan({
      name: 'original',
      attributes: { [SENTRY_SEGMENT_NAME_SOURCE]: 'route' },
    });
    const adapter = createLiveRootSpanAdapter(span);

    adapter.setName('GET /users/[id]');

    const json = spanToStaticSpanJSON(span);
    expect(json.description).toBe('GET /users/[id]');
    // `span.updateName` would normally set source to `custom`; the adapter must keep `route`.
    expect(json.data[SENTRY_SEGMENT_NAME_SOURCE]).toBe('route');
  });

  it('does not introduce a source when the span has none', () => {
    const span = new SentrySpan({ name: 'original' });
    const adapter = createLiveRootSpanAdapter(span);

    adapter.setName('GET /users');

    const json = spanToStaticSpanJSON(span);
    expect(json.description).toBe('GET /users');
    expect(json.data[SENTRY_SEGMENT_NAME_SOURCE]).toBeUndefined();
  });
});
