import { defineIntegration, getActiveSpan, getTraceData, spanIsSampled } from '@sentry/core';
import type { TraceContext } from '@solidjs/web';
import { OBSERVE } from 'solid-js';

const INTEGRATION_NAME = 'SolidServerTracePropagation';

/**
 * Continues the server's trace in the browser, so pageloads link to the request that rendered them. Works with
 * Solid's observe and dev builds; on production builds, `init` handles this itself.
 */
export const solidServerTracePropagationIntegration = defineIntegration(() => {
  return {
    name: INTEGRATION_NAME,
    setup() {
      OBSERVE?.server.trace?.provide((): Partial<TraceContext> | undefined => {
        const span = getActiveSpan();
        if (!span) {
          return undefined;
        }

        const { traceId, spanId } = span.spanContext();
        const traceData = getTraceData();
        const entries: Record<string, string> = {};
        if (traceData['sentry-trace']) {
          entries['sentry-trace'] = traceData['sentry-trace'];
        }
        if (traceData.baggage) {
          entries.baggage = traceData.baggage;
        }

        return { traceId, spanId, sampled: spanIsSampled(span), entries };
      });
    },
  };
});
