import { expect, it } from 'vitest';
import { SENTRY_OP, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { createRunner } from '../../../runner';
import { getSpanOp } from '../../../spanUtils';

it('sends spans for MCP 2026-07-28 tool calls', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);
  const spansPromise = runner.collectStreamedSpans(
    spans =>
      spans.some(span => getSpanOp(span) === 'http.server') && spans.some(span => span.name === 'tools/call my-tool'),
  );

  const response = await runner.makeRequest('post', '/mcp', {
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': 'my-tool',
    },
    data: JSON.stringify({
      jsonrpc: '2.0',
      id: 'modern-tool-call',
      method: 'tools/call',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'modern-client', version: '2.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
        name: 'my-tool',
        arguments: { message: 'ʕっ•ᴥ•ʔっ' },
      },
    }),
  });

  expect(response).toMatchObject({
    jsonrpc: '2.0',
    id: 'modern-tool-call',
    result: {
      resultType: 'complete',
      content: [{ type: 'text', text: 'Tool my-tool: ʕっ•ᴥ•ʔっ' }],
    },
  });

  const spans = await spansPromise;
  const requestSpan = spans.find(span => getSpanOp(span) === 'http.server');
  const mcpSpan = spans.find(span => span.name === 'tools/call my-tool');

  expect(requestSpan?.name).toBe('POST');
  expect(requestSpan?.attributes['url.path']?.value).toBe('/mcp');

  expect(mcpSpan?.parent_span_id).toBe(requestSpan?.span_id);
  expect(mcpSpan?.status).toBe('ok');
  expect(mcpSpan?.attributes).toMatchObject({
    [SENTRY_OP]: { type: 'string', value: 'mcp.server' },
    [SENTRY_ORIGIN]: { type: 'string', value: 'auto.function.mcp_server' },
    'mcp.transport': { type: 'string', value: 'PerRequestHTTPServerTransport' },
    'network.transport': { type: 'string', value: 'tcp' },
    'mcp.protocol.version': { type: 'string', value: '2026-07-28' },
    'mcp.client.name': { type: 'string', value: 'modern-client' },
    'mcp.client.version': { type: 'string', value: '2.0.0' },
    'mcp.server.name': { type: 'string', value: 'mcp-server-v2' },
    'mcp.server.version': { type: 'string', value: '2.0.0' },
    'mcp.method.name': { type: 'string', value: 'tools/call' },
    'mcp.request.id': { type: 'string', value: 'modern-tool-call' },
    'mcp.tool.name': { type: 'string', value: 'my-tool' },
    'mcp.request.argument.message': { type: 'string', value: '"ʕっ•ᴥ•ʔっ"' },
    'mcp.tool.result.content_count': { type: 'integer', value: 1 },
    'mcp.tool.result.content': { type: 'string', value: 'Tool my-tool: ʕっ•ᴥ•ʔっ' },
  });
});

it('sends spans for tool calls of clients without the MCP 2026-07-28 headers', async ({ signal }) => {
  const runner = createRunner(__dirname).start(signal);
  const spansPromise = runner.collectStreamedSpans(spans => spans.some(span => span.name === 'tools/call my-tool'));

  await runner.makeRequest('post', '/mcp', {
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    data: JSON.stringify({
      jsonrpc: '2.0',
      id: 'legacy-tool-call',
      method: 'tools/call',
      params: { name: 'my-tool', arguments: { message: 'legacy protocol request' } },
    }),
  });

  const mcpSpan = (await spansPromise).find(span => span.name === 'tools/call my-tool');

  expect(mcpSpan?.status).toBe('ok');
  expect(mcpSpan?.attributes).toMatchObject({
    [SENTRY_OP]: { type: 'string', value: 'mcp.server' },
    'mcp.transport': { type: 'string', value: 'WebStandardStreamableHTTPServerTransport' },
    'mcp.method.name': { type: 'string', value: 'tools/call' },
    'mcp.request.id': { type: 'string', value: 'legacy-tool-call' },
    'mcp.tool.name': { type: 'string', value: 'my-tool' },
    'mcp.request.argument.message': { type: 'string', value: '"legacy protocol request"' },
    'mcp.tool.result.content': { type: 'string', value: 'Tool my-tool: legacy protocol request' },
  });
  expect(mcpSpan?.attributes['mcp.protocol.version']).toBeUndefined();
});

it('sends feedback from a server built per request', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('span')
    .expect(envelope => {
      expect(envelope[1][0][1]).toMatchObject({
        type: 'feedback',
        contexts: {
          feedback: {
            source: 'mcp_agent',
            name: 'MCP agent (feedback-client)',
            message: 'Task: report from an agent\n\nPer-request server.',
          },
        },
      });
    })
    .start(signal);

  const response = await runner.makeRequest('post', '/mcp', {
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': 'submit_feedback',
    },
    data: JSON.stringify({
      jsonrpc: '2.0',
      id: 'feedback-call',
      method: 'tools/call',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'feedback-client', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
        name: 'submit_feedback',
        arguments: {
          task: 'report from an agent',
          kind: 'idea',
          impact: 'friction',
          description: 'Per-request server.',
        },
      },
    }),
  });

  expect(JSON.stringify(response)).toContain('Feedback sent');
  await runner.completed();
});
