import type { SerializedStreamedSpan } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

function isMcpSpan(op: string, method: string) {
  return (span: SerializedStreamedSpan): boolean =>
    span.attributes['sentry.op']?.value === op && span.attributes['mcp.method.name']?.value === method;
}

// The `Client` is never manually wrapped — these assertions only pass if the `mcpClient`
// integration auto-instrumented the constructor of the legacy (`@modelcontextprotocol/sdk` v1) SDK.
describe('MCP client spans (streamed, auto-instrumentation, v1)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createTestRunner, test) => {
    test('creates client spans and continues their trace on the server', async () => {
      const isAgent = (span: SerializedStreamedSpan): boolean => span.name === 'agent';
      const isClientInitialize = isMcpSpan('mcp.client', 'initialize');
      const isClientListTools = isMcpSpan('mcp.client', 'tools/list');
      const isClientToolCall = isMcpSpan('mcp.client', 'tools/call');
      const isServerToolCall = isMcpSpan('mcp.server', 'tools/call');

      const runner = createTestRunner();
      const spansPromise = runner.collectStreamedSpans(spans =>
        [isAgent, isClientInitialize, isClientListTools, isClientToolCall, isServerToolCall].every(matches =>
          spans.some(matches),
        ),
      );

      await runner.start().completed();

      const spans = await spansPromise;
      const agent = spans.find(isAgent)!;
      const clientInitialize = spans.find(isClientInitialize)!;
      const clientListTools = spans.find(isClientListTools)!;
      const clientToolCall = spans.find(isClientToolCall)!;
      const serverToolCall = spans.find(isServerToolCall)!;

      expect(clientInitialize.name).toBe('initialize');
      expect(clientInitialize.attributes['mcp.server.name']?.value).toBe('Echo');
      expect(clientListTools.parent_span_id).toBe(agent.span_id);

      expect(clientToolCall.name).toBe('tools/call echo');
      expect(clientToolCall.parent_span_id).toBe(agent.span_id);
      expect(clientToolCall.attributes['sentry.origin']?.value).toBe('auto.mcp.mcp_client');
      expect(clientToolCall.attributes['gen_ai.tool.name']?.value).toBe('echo');

      expect(serverToolCall.trace_id).toBe(clientToolCall.trace_id);
      expect(serverToolCall.parent_span_id).toBe(clientToolCall.span_id);
    });
  });
});
