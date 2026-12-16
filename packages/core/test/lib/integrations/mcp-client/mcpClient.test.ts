import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ERROR_TYPE,
  GEN_AI_TOOL_NAME,
  MCP_METHOD_NAME,
  MCP_PROTOCOL_VERSION,
  MCP_SERVER_NAME,
  MCP_TRANSPORT,
  NETWORK_TRANSPORT,
  RPC_RESPONSE_STATUS_CODE,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL, MCP_SERVER } from '@sentry/conventions/op';
import { getCurrentScope, setCurrentClient } from '../../../../src';
import { wrapMcpClientWithSentry } from '../../../../src/integrations/mcp-client';
import { startSpan } from '../../../../src/tracing/trace';
import type { Span } from '../../../../src/types/span';
import { spanToJSON } from '../../../../src/utils/spanUtils';
import { getDefaultTestClientOptions, TestClient } from '../../../mocks/client';
import { resetGlobals } from '../../../testutils';

interface FakeTransport {
  sent: Array<{ method?: string; params?: { _meta?: Record<string, unknown> } }>;
  start: () => Promise<void>;
  send: (message: unknown) => Promise<void>;
  onmessage?: (message: unknown) => void;
  onclose?: () => void;
  _url?: URL;
}

class StdioClientTransport implements FakeTransport {
  public sent: FakeTransport['sent'] = [];
  public onmessage?: (message: unknown) => void;
  public onclose?: () => void;
  public async start(): Promise<void> {}
  public async send(message: unknown): Promise<void> {
    this.sent.push(message as FakeTransport['sent'][number]);
  }
}

class StreamableHTTPClientTransport extends StdioClientTransport {
  public _url: URL;
  public constructor(url: string) {
    super();
    this._url = new URL(url);
  }
}

/** Mirrors the MCP SDK: `connect()` sets the transport handlers, then starts it. */
function createFakeMcpClient() {
  return {
    callTool: vi.fn(),
    async connect(transport: FakeTransport): Promise<void> {
      transport.onmessage = () => undefined;
      transport.onclose = () => undefined;
      await transport.start();
    },
  };
}

async function connect(transport: FakeTransport = new StdioClientTransport()): Promise<FakeTransport> {
  const client = wrapMcpClientWithSentry(createFakeMcpClient());
  await client.connect(transport);
  return transport;
}

function toolCall(id = 1) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'get-weather', arguments: { city: 'Vienna' } } };
}

function toolResult(id = 1) {
  return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'sunny' }] } };
}

describe('wrapMcpClientWithSentry', () => {
  let endedSpans: Span[];

  function initClient(options: Parameters<typeof getDefaultTestClientOptions>[0] = {}): void {
    const client = new TestClient(
      getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate: 1, ...options }),
    );
    setCurrentClient(client);
    client.init();
    endedSpans = [];
    client.on('spanEnd', span => {
      endedSpans.push(span);
    });
  }

  function endedMcpClientSpans() {
    return endedSpans.map(span => spanToJSON(span)).filter(json => json.attributes[SENTRY_OP] === 'mcp.client');
  }

  beforeEach(() => {
    resetGlobals();
    initClient();
  });

  afterEach(() => {
    getCurrentScope().setClient(undefined);
  });

  it('records a request as an mcp.client span that ends with its response', async () => {
    const transport = await connect();

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
    });
    expect(endedMcpClientSpans()).toHaveLength(0);

    transport.onmessage!(toolResult());

    const [span] = endedMcpClientSpans();
    expect(span).toBeDefined();
    expect(span!.name).toBe('tools/call get-weather');
    expect(span!.attributes).toMatchObject({
      [SENTRY_ORIGIN]: 'auto.mcp.mcp_client',
      [MCP_METHOD_NAME]: 'tools/call',
      [MCP_TRANSPORT]: 'StdioClientTransport',
      [NETWORK_TRANSPORT]: 'pipe',
      'mcp.request.argument.city': '"Vienna"',
      'mcp.tool.result.content': 'sunny',
    });
  });

  it('sends the trace context of the mcp.client span in params._meta', async () => {
    const transport = await connect();

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
    });
    transport.onmessage!(toolResult());

    const [span] = endedMcpClientSpans();
    expect(transport.sent[0]!.params!._meta!['sentry-trace']).toBe(`${span!.trace_id}-${span!.span_id}-1`);
  });

  it('propagates without a span when no span is active', async () => {
    const transport = await connect();

    await transport.send(toolCall());
    transport.onmessage!(toolResult());

    expect(endedMcpClientSpans()).toHaveLength(0);
    expect(transport.sent[0]!.params!._meta!['sentry-trace']).toEqual(expect.any(String));
  });

  it.each([
    ['always propagates to a transport without a URL', new StdioClientTransport(), true],
    [
      'propagates to a URL that matches tracePropagationTargets',
      new StreamableHTTPClientTransport('https://mcp.example.com/mcp'),
      true,
    ],
    [
      'does not propagate to a URL that does not match tracePropagationTargets',
      new StreamableHTTPClientTransport('https://third-party.dev/mcp'),
      false,
    ],
  ])('%s', async (_, transport, propagates) => {
    initClient({ tracePropagationTargets: ['mcp.example.com'] });
    await connect(transport);

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
    });

    expect(transport.sent[0]!.params?._meta?.['sentry-trace'] !== undefined).toBe(propagates);
  });

  it('adds MCP attributes to an active gen_ai.execute_tool span instead of starting a child span', async () => {
    const transport = await connect();

    let toolSpan: Span | undefined;
    await startSpan(
      { name: 'execute_tool get-weather', op: GEN_AI_EXECUTE_TOOL, attributes: { [GEN_AI_TOOL_NAME]: 'get-weather' } },
      async span => {
        toolSpan = span;
        await transport.send(toolCall());
        transport.onmessage!(toolResult());
      },
    );

    expect(endedMcpClientSpans()).toHaveLength(0);
    const json = spanToJSON(toolSpan!);
    expect(json.attributes).toMatchObject({
      [SENTRY_OP]: GEN_AI_EXECUTE_TOOL,
      [MCP_METHOD_NAME]: 'tools/call',
      'mcp.tool.result.content': 'sunny',
    });
    expect(transport.sent[0]!.params!._meta!['sentry-trace']).toBe(`${json.trace_id}-${json.span_id}-1`);
  });

  it('starts a child span under a gen_ai.execute_tool span of another tool', async () => {
    const transport = await connect();

    await startSpan(
      { name: 'execute_tool other', op: GEN_AI_EXECUTE_TOOL, attributes: { [GEN_AI_TOOL_NAME]: 'other' } },
      async () => {
        await transport.send(toolCall());
        transport.onmessage!(toolResult());
      },
    );

    expect(endedMcpClientSpans()).toHaveLength(1);
  });

  it("adds MCP attributes to the MCP SDK's own client span", async () => {
    const transport = await connect();

    let upstreamSpan: Span | undefined;
    await startSpan({ name: 'tools/call', attributes: { [MCP_METHOD_NAME]: 'tools/call' } }, async span => {
      upstreamSpan = span;
      await transport.send(toolCall());
      transport.onmessage!(toolResult());
    });

    expect(endedSpans.filter(span => span !== upstreamSpan)).toHaveLength(0);
    expect(spanToJSON(upstreamSpan!).attributes).toMatchObject({
      [SENTRY_OP]: 'mcp.client',
      [SENTRY_ORIGIN]: 'auto.mcp.mcp_client',
      'mcp.tool.result.content': 'sunny',
    });
  });

  it('starts a child span when an MCP server handler calls another MCP server', async () => {
    const transport = await connect();

    await startSpan(
      { name: 'tools/call', op: MCP_SERVER, attributes: { [MCP_METHOD_NAME]: 'tools/call' } },
      async () => {
        await transport.send(toolCall());
        transport.onmessage!(toolResult());
      },
    );

    expect(endedMcpClientSpans()).toHaveLength(1);
  });

  it('adds the server info of an initialize response sent outside of a span', async () => {
    const transport = await connect();

    await transport.send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
    transport.onmessage!({
      jsonrpc: '2.0',
      id: 0,
      result: { protocolVersion: '2025-06-18', serverInfo: { name: 'weather', version: '1.0.0' } },
    });
    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
    });
    transport.onmessage!(toolResult());

    const [tool] = endedMcpClientSpans();
    expect(tool!.attributes).toMatchObject({ [MCP_SERVER_NAME]: 'weather', [MCP_PROTOCOL_VERSION]: '2025-06-18' });
  });

  it('adds the server info of the initialize response to later spans', async () => {
    const transport = await connect();

    await startSpan({ name: 'parent' }, async () => {
      await transport.send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} });
      transport.onmessage!({
        jsonrpc: '2.0',
        id: 0,
        result: { protocolVersion: '2025-06-18', serverInfo: { name: 'weather', version: '1.0.0' } },
      });
      await transport.send(toolCall());
      transport.onmessage!(toolResult());
    });

    const [initialize, tool] = endedMcpClientSpans();
    expect(initialize!.attributes).toMatchObject({
      [MCP_SERVER_NAME]: 'weather',
      [MCP_PROTOCOL_VERSION]: '2025-06-18',
    });
    expect(tool!.attributes).toMatchObject({ [MCP_SERVER_NAME]: 'weather', [MCP_PROTOCOL_VERSION]: '2025-06-18' });
  });

  it('marks a span as errored for a JSON-RPC server error response', async () => {
    const transport = await connect();

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
    });
    transport.onmessage!({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'boom' } });

    const [span] = endedMcpClientSpans();
    expect(span!.status).toBe('error');
    expect(span!.attributes[RPC_RESPONSE_STATUS_CODE]).toBe('-32603');
  });

  it('marks a span as errored for a tool result with isError', async () => {
    const transport = await connect();

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
    });
    transport.onmessage!({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: 'city not found' }], isError: true },
    });

    const [span] = endedMcpClientSpans();
    expect(span!.status).toBe('error');
    expect(span!.attributes[ERROR_TYPE]).toBe('tool_error');
  });

  it('ends the span of a cancelled request', async () => {
    const transport = await connect();

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
      await transport.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
    });

    expect(endedMcpClientSpans()).toHaveLength(1);
  });

  it('ends pending spans when the transport closes', async () => {
    const transport = await connect();

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall(1));
      await transport.send(toolCall(2));
    });
    transport.onclose!();

    expect(endedMcpClientSpans()).toHaveLength(2);
  });

  it('does not wrap the same client twice', async () => {
    const client = wrapMcpClientWithSentry(wrapMcpClientWithSentry(createFakeMcpClient()));
    const transport = new StdioClientTransport();
    await client.connect(transport);

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
    });
    transport.onmessage!(toolResult());

    expect(endedMcpClientSpans()).toHaveLength(1);
  });

  it('applies options of a later call that the first call left unset', async () => {
    const client = wrapMcpClientWithSentry(wrapMcpClientWithSentry(createFakeMcpClient()), { recordInputs: false });
    const transport = new StdioClientTransport();
    await client.connect(transport);

    await startSpan({ name: 'parent' }, async () => {
      await transport.send(toolCall());
    });
    transport.onmessage!(toolResult());

    expect(endedMcpClientSpans()[0]!.attributes['mcp.request.argument.city']).toBeUndefined();
  });
});
