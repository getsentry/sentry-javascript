import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCurrentScope, setCurrentClient, startSpan } from '../../../../src';
import { wrapMcpClientWithSentry } from '../../../../src/integrations/mcp-client';
import type { Span } from '../../../../src/types/span';
import { spanToJSON } from '../../../../src/utils/spanUtils';
import { getDefaultTestClientOptions, TestClient } from '../../../mocks/client';

class StreamableHTTPClientTransport {
  public sessionId = 'session-1';
  public protocolVersion = '2025-06-18';
  public _url: URL;

  public constructor(url: string) {
    this._url = new URL(url);
  }
}

class InMemoryTransport {}

type McpRequest = { method: string; params?: Record<string, unknown> };

function createMcpClient(
  respond: (request: McpRequest) => Promise<unknown>,
  transport: object = new InMemoryTransport(),
) {
  const sent: McpRequest[] = [];
  const client = {
    transport,
    _requestMessageId: 3,
    getServerVersion: () => ({ name: 'echo-server', version: '1.0.0' }),
    request(request: McpRequest) {
      sent.push(request);
      return respond(request);
    },
  };
  return { client: wrapMcpClientWithSentry(client), sent };
}

let endedSpans: Span[] = [];

function initClient(options: Parameters<typeof getDefaultTestClientOptions>[0] = {}): void {
  const client = new TestClient(
    getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate: 1, ...options }),
  );
  setCurrentClient(client);
  client.init();
  client.on('spanEnd', span => endedSpans.push(span));
}

function mcpClientSpan() {
  const span = endedSpans.map(spanToJSON).find(json => json.attributes['sentry.op'] === 'mcp.client');
  expect(span, 'expected an mcp.client span').toBeDefined();
  return span!;
}

describe('wrapMcpClientWithSentry', () => {
  beforeEach(() => {
    endedSpans = [];
    initClient();
  });

  afterEach(() => {
    getCurrentScope().setClient(undefined);
  });

  it('starts a child mcp.client span for a tool call', async () => {
    const { client } = createMcpClient(async () => ({ content: [{ type: 'text', text: 'ok' }] }));

    const parentSpanId = await startSpan({ name: 'agent' }, async parent => {
      await client.request({ method: 'tools/call', params: { name: 'echo', arguments: { message: 'hi' } } });
      return parent.spanContext().spanId;
    });

    const span = mcpClientSpan();
    expect(span.name).toBe('tools/call echo');
    expect(span.parent_span_id).toBe(parentSpanId);
    expect(span.attributes).toMatchObject({
      'sentry.origin': 'auto.mcp.mcp_client',
      'mcp.method.name': 'tools/call',
      'mcp.tool.name': 'echo',
      'gen_ai.operation.name': 'execute_tool',
      'gen_ai.tool.name': 'echo',
      'jsonrpc.request.id': '3',
      'mcp.transport': 'InMemoryTransport',
      'mcp.server.name': 'echo-server',
    });
  });

  it('puts the client span trace context into params._meta', async () => {
    const { client, sent } = createMcpClient(async () => ({ content: [] }));

    await client.request({ method: 'tools/call', params: { name: 'echo', _meta: { progressToken: 1 } } });

    const span = mcpClientSpan();
    expect(sent[0]?.params?._meta).toMatchObject({
      progressToken: 1,
      'sentry-trace': `${span.trace_id}-${span.span_id}-1`,
    });
  });

  it('marks a tool result with isError as a tool error', async () => {
    const { client } = createMcpClient(async () => ({ content: [], isError: true }));

    await client.request({ method: 'tools/call', params: { name: 'echo' } });

    const span = mcpClientSpan();
    expect(span.status).toBe('error');
    expect(span.attributes['error.type']).toBe('tool_error');
  });

  it('records the JSON-RPC error code of a rejected request and rethrows the error', async () => {
    const error = Object.assign(new Error('MCP error -32001: Request timed out'), { code: -32001 });
    const { client } = createMcpClient(async () => Promise.reject(error));

    await expect(client.request({ method: 'tools/list' })).rejects.toBe(error);

    const span = mcpClientSpan();
    expect(span.name).toBe('tools/list');
    expect(span.status).toBe('error');
    expect(span.attributes).toMatchObject({
      'sentry.status.message': 'MCP error -32001: Request timed out',
      'error.type': '-32001',
      'rpc.response.status_code': '-32001',
    });
  });

  it('records the negotiated protocol version and server of an initialize request', async () => {
    const { client } = createMcpClient(async () => ({
      protocolVersion: '2025-06-18',
      serverInfo: { name: 'weather', version: '2.0.0' },
    }));

    await client.request({ method: 'initialize', params: { protocolVersion: '2025-06-18' } });

    expect(mcpClientSpan().attributes).toMatchObject({
      'mcp.protocol.version': '2025-06-18',
      'mcp.server.name': 'weather',
      'mcp.server.version': '2.0.0',
    });
  });

  it('adds HTTP transport session, protocol and server address attributes', async () => {
    const { client } = createMcpClient(
      async () => ({ content: [] }),
      new StreamableHTTPClientTransport('https://mcp.example.com/mcp'),
    );

    await client.request({ method: 'tools/list' });

    expect(mcpClientSpan().attributes).toMatchObject({
      'mcp.session.id': 'session-1',
      'mcp.protocol.version': '2025-06-18',
      'mcp.transport': 'StreamableHTTPClientTransport',
      'network.transport': 'tcp',
      'server.address': 'mcp.example.com',
      'server.port': 443,
    });
  });

  it.each([
    ['mcp.example.com', true],
    ['internal.example.com', false],
  ])('with tracePropagationTargets [%s], sends trace context: %s', async (target, propagates) => {
    getCurrentScope().setClient(undefined);
    initClient({ tracePropagationTargets: [target] });
    const { client, sent } = createMcpClient(
      async () => ({ content: [] }),
      new StreamableHTTPClientTransport('https://mcp.example.com/mcp'),
    );

    await client.request({ method: 'tools/list' });

    const meta = sent[0]?.params?._meta as Record<string, unknown> | undefined;
    expect(meta?.['sentry-trace'] !== undefined).toBe(propagates);
  });

  it.each([
    [true, { 'mcp.request.argument.message': '"hi"' }],
    [false, {}],
  ])('records tool arguments only when recordInputs is %s', async (recordInputs, expected) => {
    const sent: McpRequest[] = [];
    const client = wrapMcpClientWithSentry(
      {
        request: async (request: McpRequest) => {
          sent.push(request);
          return { content: [] };
        },
      },
      { recordInputs, recordOutputs: false },
    );

    await client.request({ method: 'tools/call', params: { name: 'echo', arguments: { message: 'hi' } } });

    const argumentAttributes = Object.fromEntries(
      Object.entries(mcpClientSpan().attributes).filter(([key]) => key.startsWith('mcp.request.argument.')),
    );
    expect(argumentAttributes).toEqual(expected);
  });

  it('wraps a client only once', async () => {
    const { client } = createMcpClient(async () => ({ content: [] }));
    wrapMcpClientWithSentry(client);

    await client.request({ method: 'ping' });

    expect(endedSpans.map(spanToJSON).filter(json => json.attributes['sentry.op'] === 'mcp.client')).toHaveLength(1);
  });
});
