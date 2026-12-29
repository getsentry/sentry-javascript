import type { Tracer } from '@opentelemetry/api';
import { trace } from '@opentelemetry/api';
import { FAAS_COLDSTART } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { spanToJSON } from '@sentry/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ATTR_NEXT_SPAN_TYPE } from '../../src/common/nextSpanAttributes';
import { init } from '../../src/server';

const requestSpanOptions = { attributes: { [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest' } };

describe.each(['Instrumentation.loadModule', 'Instrumentation.register'])('%s span', spanType => {
  const instrumentationSpanOptions = { attributes: { [ATTR_NEXT_SPAN_TYPE]: spanType } };
  let tracer: Tracer;

  beforeAll(() => {
    init({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate: 1 });
    tracer = trace.getTracer('next.js');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function getRequestAttributes(): Record<string, unknown> {
    return tracer.startActiveSpan('GET', requestSpanOptions, requestSpan => {
      const instrumentationSpan = tracer.startSpan('setup', instrumentationSpanOptions);
      expect(instrumentationSpan.isRecording()).toBe(true);
      return spanToJSON(requestSpan as Span).attributes;
    });
  }

  it('is not recorded outside of a request', () => {
    expect(tracer.startSpan('setup', instrumentationSpanOptions).isRecording()).toBe(false);
  });

  it('marks the request it runs in as a cold start on Vercel', () => {
    vi.stubEnv('VERCEL', '1');
    expect(getRequestAttributes()[FAAS_COLDSTART]).toBe(true);
  });

  it('does not mark the request it runs in as a cold start outside of Vercel', () => {
    vi.stubEnv('VERCEL', undefined);
    expect(getRequestAttributes()[FAAS_COLDSTART]).toBeUndefined();
  });
});
