import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';

test('sends spans for MCP 2026-07-28 tool calls through createMcpHandler of agents', async ({ baseURL }) => {
  const requestSpanPromise = waitForStreamedSpan(
    'cloudflare-mcp-agent',
    span =>
      getSpanOp(span) === 'http.server' && span.attributes['url.full']?.value === `${baseURL}/mcp-stateless?modern`,
  );
  const mcpSpanPromise = waitForStreamedSpan(
    'cloudflare-mcp-agent',
    span =>
      span.name === 'tools/call stateless-tool' && span.attributes['mcp.request.id']?.value === 'modern-tool-call',
  );

  const response = await fetch(`${baseURL}/mcp-stateless?modern`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': 'stateless-tool',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'modern-tool-call',
      method: 'tools/call',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'modern-client', version: '2.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
        name: 'stateless-tool',
        arguments: { message: 'modern protocol request' },
      },
    }),
  });

  expect(response.status).toBe(200);
  await expect(response.text()).resolves.toContain('Tool stateless-tool: modern protocol request');

  const requestSpan = await requestSpanPromise;
  const mcpSpan = await mcpSpanPromise;

  expect(mcpSpan.trace_id).toBe(requestSpan.trace_id);
  expect(mcpSpan.parent_span_id).toBe(requestSpan.span_id);
  expect(mcpSpan.status).toBe('ok');
  expect(getSpanOp(mcpSpan)).toBe('mcp.server');
  expect(mcpSpan.attributes['mcp.transport']?.value).toBe('PerRequestHTTPServerTransport');
  expect(mcpSpan.attributes['mcp.protocol.version']?.value).toBe('2026-07-28');
  expect(mcpSpan.attributes['mcp.client.name']?.value).toBe('modern-client');
  expect(mcpSpan.attributes['mcp.server.name']?.value).toBe('cloudflare-mcp-stateless');
  expect(mcpSpan.attributes['mcp.tool.result.content_count']?.value).toBe(1);
});

test('sends spans for legacy-compatible tool calls through createMcpHandler of agents', async ({ baseURL }) => {
  const mcpSpanPromise = waitForStreamedSpan(
    'cloudflare-mcp-agent',
    span =>
      span.name === 'tools/call stateless-tool' && span.attributes['mcp.request.id']?.value === 'legacy-tool-call',
  );

  const response = await fetch(`${baseURL}/mcp-stateless`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'legacy-tool-call',
      method: 'tools/call',
      params: { name: 'stateless-tool', arguments: { message: 'legacy protocol request' } },
    }),
  });

  expect(response.status).toBe(200);
  await expect(response.text()).resolves.toContain('Tool stateless-tool: legacy protocol request');

  const mcpSpan = await mcpSpanPromise;

  expect(mcpSpan.status).toBe('ok');
  expect(getSpanOp(mcpSpan)).toBe('mcp.server');
  expect(mcpSpan.attributes['mcp.transport']?.value).toBe('WebStandardStreamableHTTPServerTransport');
  expect(mcpSpan.attributes['mcp.protocol.version']).toBeUndefined();
  expect(mcpSpan.attributes['mcp.tool.result.content_count']?.value).toBe(1);
});
