import type { SerializedStreamedSpanContainer } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

type SpanItem = SerializedStreamedSpanContainer['items'][number];

function findSpan(spans: SpanItem[], op: string): SpanItem {
  const span = spans.find(
    item => item.attributes['sentry.op']?.value === op && item.attributes['mcp.method.name']?.value === 'tools/call',
  );
  expect(span, `expected an ${op} span for tools/call`).toBeDefined();
  return span!;
}

describe('MCP client spans (auto-instrumentation)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  for (const version of ['v1']) {
    createEsmAndCjsTests(__dirname, `scenario-${version}.mjs`, 'instrument.mjs', (createTestRunner, test) => {
      test(`${version}: records tool calls and continues the trace on the server`, async () => {
        const runner = createTestRunner();
        const hasToolCall = (op: string) => (spans: SpanItem[]) =>
          spans.some(
            span =>
              span.attributes['sentry.op']?.value === op && span.attributes['mcp.method.name']?.value === 'tools/call',
          );
        const clientSpansPromise = runner.collectStreamedSpans(hasToolCall('mcp.client'));
        const serverSpansPromise = runner.collectStreamedSpans(hasToolCall('mcp.server'));

        await runner.start().completed();

        const [clientSpans, serverSpans] = await Promise.all([clientSpansPromise, serverSpansPromise]);
        const clientSpan = findSpan(clientSpans, 'mcp.client');
        const agentRun = clientSpans.find(span => span.name === 'agent run');

        expect(clientSpan.name).toBe('tools/call echo');
        expect(clientSpan.parent_span_id).toBe(agentRun?.span_id);
        expect(clientSpan.attributes['sentry.origin']?.value).toBe('auto.mcp.mcp_client');
        expect(clientSpan.attributes['mcp.server.name']?.value).toBe('Echo');
        expect(clientSpan.attributes['mcp.tool.result.content']?.value).toBe('Tool echo');

        const serverSpan = findSpan(serverSpans, 'mcp.server');
        expect(serverSpan.trace_id).toBe(clientSpan.trace_id);
        expect(serverSpan.parent_span_id).toBe(clientSpan.span_id);
      });
    });
  }
});
