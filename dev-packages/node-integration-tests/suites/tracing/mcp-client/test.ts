import {
  MCP_METHOD_NAME,
  MCP_SERVER_NAME,
  MCP_TOOL_RESULT_CONTENT,
  NETWORK_TRANSPORT,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { MCP_SERVER } from '@sentry/conventions/op';
import type { SerializedStreamedSpanContainer } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import { supports } from '../../../utils';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

type SpanItem = SerializedStreamedSpanContainer['items'][number];

function isToolCall(span: SpanItem, op: string): boolean {
  return span.attributes[SENTRY_OP]?.value === op && span.attributes[MCP_METHOD_NAME]?.value === 'tools/call';
}

function hasToolCall(op: string): (spans: SpanItem[]) => boolean {
  return spans => spans.some(span => isToolCall(span, op));
}

function findSpan(spans: SpanItem[], op: string): SpanItem {
  const span = spans.find(item => isToolCall(item, op));
  expect(span, `expected an ${op} span for tools/call`).toBeDefined();
  return span!;
}

describe('MCP client spans (auto-instrumentation)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  for (const version of ['v1', 'v2']) {
    createEsmAndCjsTests(__dirname, `scenario-${version}.mjs`, 'instrument.mjs', (createTestRunner, test) => {
      test(`${version}: records tool calls and continues the trace on the server`, async () => {
        const runner = createTestRunner();
        const clientSpansPromise = runner.collectStreamedSpans(hasToolCall('mcp.client'));
        const serverSpansPromise = runner.collectStreamedSpans(hasToolCall(MCP_SERVER));

        await runner.start().completed();

        const [clientSpans, serverSpans] = await Promise.all([clientSpansPromise, serverSpansPromise]);
        const clientSpan = findSpan(clientSpans, 'mcp.client');
        const agentRun = clientSpans.find(span => span.name === 'agent run');

        expect(clientSpan.name).toBe('tools/call echo');
        expect(clientSpan.parent_span_id).toBe(agentRun?.span_id);
        expect(clientSpan.attributes[SENTRY_ORIGIN]?.value).toBe('auto.mcp.mcp_client');
        expect(clientSpan.attributes[MCP_SERVER_NAME]?.value).toBe('Echo');
        expect(clientSpan.attributes[MCP_TOOL_RESULT_CONTENT]?.value).toBe('Tool echo');

        const serverSpan = findSpan(serverSpans, MCP_SERVER);
        expect(serverSpan.trace_id).toBe(clientSpan.trace_id);
        expect(serverSpan.parent_span_id).toBe(clientSpan.span_id);
      });
    });

    // The scenario starts the server with the `process.execArgv` of Node.
    describe.runIf(supports({ runtimes: ['node'] }))('stdio', () => {
      createEsmAndCjsTests(
        __dirname,
        `scenario-stdio-${version}.mjs`,
        'instrument-stdio.mjs',
        (createTestRunner, test) => {
          test(`${version}: continues the trace in a server process`, async () => {
            const runner = createTestRunner().withMockSentryServer();
            const clientSpansPromise = runner.collectStreamedSpans(hasToolCall('mcp.client'));
            const serverSpansPromise = runner.collectStreamedSpans(hasToolCall(MCP_SERVER));

            await runner.start().completed();

            const [clientSpans, serverSpans] = await Promise.all([clientSpansPromise, serverSpansPromise]);
            const clientSpan = findSpan(clientSpans, 'mcp.client');
            const serverSpan = findSpan(serverSpans, MCP_SERVER);

            expect(clientSpan.attributes[NETWORK_TRANSPORT]?.value).toBe('pipe');
            expect(serverSpan.attributes[NETWORK_TRANSPORT]?.value).toBe('pipe');
            expect(serverSpan.trace_id).toBe(clientSpan.trace_id);
            expect(serverSpan.parent_span_id).toBe(clientSpan.span_id);
          });
        },
      );
    });
  }
});
