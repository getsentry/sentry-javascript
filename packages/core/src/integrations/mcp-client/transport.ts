import {
  ERROR_TYPE,
  GEN_AI_TOOL_NAME,
  MCP_METHOD_NAME,
  MCP_PROTOCOL_VERSION,
  MCP_SESSION_ID,
  MCP_TOOL_RESULT_IS_ERROR,
  MCP_TRANSPORT,
  NETWORK_PROTOCOL_VERSION,
  NETWORK_TRANSPORT,
  RPC_RESPONSE_STATUS_CODE,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EXECUTE_TOOL, MCP_SERVER } from '@sentry/conventions/op';
import { getClient } from '../../currentScopes';
import { SPAN_STATUS_ERROR } from '../../tracing/spanstatus';
import { MCP_CLIENT_SPAN_NAME_FALLBACK } from '../../tracing/spans/spanNames';
import { startInactiveSpan, withActiveSpan } from '../../tracing/trace';
import type { Span } from '../../types/span';
import { isObjectLike } from '../../utils/is';
import { LRUMap } from '../../utils/lru';
import { fill } from '../../utils/object';
import { getActiveSpan, spanToJSON } from '../../utils/spanUtils';
import { shouldPropagateTraceForUrl } from '../../utils/tracePropagationTargets';
import { buildTypeSpecificAttributes } from '../mcp-server/attributeExtraction';
import { isJsonRpcServerError } from '../mcp-server/errorCapture';
import { filterMcpPiiFromSpanData } from '../mcp-server/piiFiltering';
import { extractPromptResultAttributes, extractToolResultAttributes } from '../mcp-server/resultExtraction';
import {
  buildServerAttributesFromInfo,
  extractSessionDataFromInitializeResponse,
  extractSessionDataFromResponse,
  getTransportTypes,
} from '../mcp-server/sessionExtraction';
import { getMcpRequestSpanName } from '../mcp-server/spans';
import { injectMcpTraceContext } from '../mcp-server/tracePropagation';
import { resolveMcpOptions } from '../mcp-server/transport';
import type {
  JsonRpcError,
  JsonRpcRequest,
  McpServerWrapperOptions,
  MCPTransport,
  PartyInfo,
  RequestId,
  ResolvedMcpOptions,
} from '../mcp-server/types';
import { isJsonRpcNotification, isJsonRpcRequest, isJsonRpcResponse } from '../mcp-server/validation';

// TODO: Use `MCP_CLIENT` from `@sentry/conventions/op` once getsentry/sentry-conventions#858 is released.
const MCP_CLIENT_OP = 'mcp.client';
const MCP_CLIENT_ORIGIN = 'auto.mcp.mcp_client';

interface PendingRequest {
  span: Span;
  method: string;
  capturePolicy: ResolvedMcpOptions;
  /** Whether this instrumentation started the span, and so ends it. */
  owned: boolean;
}

interface ClientTransportState {
  pending: Map<RequestId, PendingRequest>;
  /** Tracked separately, since `initialize` is usually sent outside of a span, but its response describes the server. */
  initializeRequestId?: RequestId;
  serverInfo?: PartyInfo;
  protocolVersion?: string;
}

const propagationDecisionMap = new LRUMap<string, boolean>(100);

/** HTTP and SSE transports of the MCP SDK (v1 and v2) keep the server URL in `_url`. */
function getTransportUrl(transport: MCPTransport): string | undefined {
  const url = (transport as { _url?: unknown })._url;
  if (typeof url === 'string') {
    return url;
  }
  return isObjectLike(url) && typeof url.href === 'string' ? url.href : undefined;
}

/** Transports without a URL (stdio, in-memory) always propagate, since they don't leave the user's own setup. */
function shouldPropagateToTransport(transport: MCPTransport): boolean {
  const url = getTransportUrl(transport);
  if (!url) {
    return true;
  }
  return shouldPropagateTraceForUrl(url, getClient()?.getOptions().tracePropagationTargets, propagationDecisionMap);
}

/**
 * Returns the active span when it already represents this request, so it is enriched instead of getting an
 * `mcp.client` child: the MCP SDK's own OpenTelemetry client span (v2.5+), or a `gen_ai.execute_tool` span of an
 * agent framework that runs this tool through MCP. This follows the OpenTelemetry MCP semantic conventions.
 */
function getExistingSpanForRequest(activeSpan: Span, request: JsonRpcRequest): Span | undefined {
  const { attributes } = spanToJSON(activeSpan);
  const op = attributes[SENTRY_OP];

  if (op === GEN_AI_EXECUTE_TOOL) {
    const toolName = attributes[GEN_AI_TOOL_NAME];
    const isSameTool = toolName === undefined || toolName === request.params?.name;
    return request.method === 'tools/call' && isSameTool ? activeSpan : undefined;
  }

  // Our own `mcp.server` span carries the method too, when a server handler calls another MCP server.
  return op !== MCP_SERVER && attributes[MCP_METHOD_NAME] === request.method ? activeSpan : undefined;
}

function buildRequestAttributes(
  request: JsonRpcRequest,
  transport: MCPTransport,
  state: ClientTransportState,
  capturePolicy: ResolvedMcpOptions,
): Record<string, string | number> {
  const { mcpTransport, networkTransport } = getTransportTypes(transport);
  const sessionId = transport.sessionId;

  const rawAttributes: Record<string, string | number> = {
    [MCP_METHOD_NAME]: request.method,
    ...buildTypeSpecificAttributes('request', request, request.params, capturePolicy.recordInputs),
    ...(sessionId && { [MCP_SESSION_ID]: sessionId }),
    [MCP_TRANSPORT]: mcpTransport,
    [NETWORK_TRANSPORT]: networkTransport,
    [NETWORK_PROTOCOL_VERSION]: '2.0',
    ...(state.protocolVersion && { [MCP_PROTOCOL_VERSION]: state.protocolVersion }),
    ...buildServerAttributesFromInfo(state.serverInfo),
  };

  const userInfo = Boolean(getClient()?.getDataCollectionOptions().userInfo);
  return filterMcpPiiFromSpanData(rawAttributes, userInfo) as Record<string, string | number>;
}

function updateServerInfo(state: ClientTransportState, id: RequestId, result: unknown): void {
  const sessionData =
    id === state.initializeRequestId
      ? extractSessionDataFromInitializeResponse(result)
      : extractSessionDataFromResponse(result);
  if (sessionData.serverInfo) {
    state.serverInfo = sessionData.serverInfo;
  }
  if (sessionData.protocolVersion) {
    state.protocolVersion = sessionData.protocolVersion;
  }
}

function applyResponse(
  state: ClientTransportState,
  pending: PendingRequest,
  result: unknown,
  error: JsonRpcError | undefined,
): void {
  const { span, method, capturePolicy } = pending;

  span.setAttributes(buildServerAttributesFromInfo(state.serverInfo));
  if (state.protocolVersion) {
    span.setAttribute(MCP_PROTOCOL_VERSION, state.protocolVersion);
  }

  if (error) {
    // The calling code gets the error as a rejected promise and decides whether it is one, so no event is captured.
    span.setAttribute(RPC_RESPONSE_STATUS_CODE, String(error.code));
    if (isJsonRpcServerError(error.code)) {
      span.setAttribute(ERROR_TYPE, String(error.code));
      span.setStatus({ code: SPAN_STATUS_ERROR, message: error.message });
    }
  } else if (method === 'tools/call') {
    const toolAttributes = extractToolResultAttributes(result, capturePolicy.recordOutputs);
    span.setAttributes(toolAttributes);
    // oxlint-disable-next-line typescript/no-deprecated -- Same classification as the server span.
    if (toolAttributes[MCP_TOOL_RESULT_IS_ERROR] === true) {
      span.setAttribute(ERROR_TYPE, 'tool_error');
      span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
    }
  } else if (method === 'prompts/get') {
    span.setAttributes(extractPromptResultAttributes(result, capturePolicy.recordOutputs));
  }
}

function settle(state: ClientTransportState, id: RequestId, finish: (pending: PendingRequest) => void): void {
  const pending = state.pending.get(id);
  if (!pending) {
    return;
  }
  state.pending.delete(id);
  finish(pending);
  if (pending.owned) {
    pending.span.end();
  }
}

function cancel(pending: PendingRequest): void {
  pending.span.setStatus({ code: SPAN_STATUS_ERROR, message: 'cancelled' });
}

function sendRequest(
  transport: MCPTransport,
  state: ClientTransportState,
  options: McpServerWrapperOptions,
  request: JsonRpcRequest,
  send: (message: unknown) => unknown,
): Promise<unknown> {
  const sendWithTraceContext = async (): Promise<unknown> =>
    send(shouldPropagateToTransport(transport) ? injectMcpTraceContext(request) : request);

  // Like outgoing HTTP requests, a request outside of a trace still propagates, but gets no span.
  const activeSpan = getActiveSpan();
  if (!activeSpan) {
    return sendWithTraceContext();
  }

  const capturePolicy = resolveMcpOptions(options);
  const attributes = buildRequestAttributes(request, transport, state, capturePolicy);

  const existingSpan = getExistingSpanForRequest(activeSpan, request);
  if (existingSpan) {
    // The MCP SDK's span has no op of its own, unlike a `gen_ai.execute_tool` span.
    const isUpstreamMcpSpan = spanToJSON(existingSpan).attributes[SENTRY_OP] !== GEN_AI_EXECUTE_TOOL;
    existingSpan.setAttributes(
      isUpstreamMcpSpan
        ? { ...attributes, [SENTRY_OP]: MCP_CLIENT_OP, [SENTRY_ORIGIN]: MCP_CLIENT_ORIGIN }
        : attributes,
    );
    state.pending.set(request.id, { span: existingSpan, method: request.method, capturePolicy, owned: false });
    return sendWithTraceContext();
  }

  const span = startInactiveSpan({
    name: getMcpRequestSpanName(request.method, request.params) ?? MCP_CLIENT_SPAN_NAME_FALLBACK,
    attributes: { ...attributes, [SENTRY_OP]: MCP_CLIENT_OP, [SENTRY_ORIGIN]: MCP_CLIENT_ORIGIN },
  });
  state.pending.set(request.id, { span, method: request.method, capturePolicy, owned: true });

  return withActiveSpan(span, async () => {
    try {
      return await sendWithTraceContext();
    } catch (error) {
      settle(state, request.id, () => span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' }));
      throw error;
    }
  });
}

/**
 * Instruments a client transport: each outgoing request gets an `mcp.client` span that ends when its response arrives,
 * and carries the trace context in `params._meta`.
 * @param transport - The transport the client connects with
 * @param options - Input and output capture overrides
 */
export function instrumentMcpClientTransport(transport: MCPTransport, options: McpServerWrapperOptions): void {
  const state: ClientTransportState = { pending: new Map() };

  if (transport.send) {
    fill(transport, 'send', originalSend => {
      return function (this: MCPTransport, message: unknown, ...restArgs: unknown[]) {
        const send = (outgoing: unknown): unknown =>
          (originalSend as (...args: unknown[]) => unknown).call(this, outgoing, ...restArgs);

        if (isJsonRpcRequest(message)) {
          if (message.method === 'initialize') {
            state.initializeRequestId = message.id;
          }
          return sendRequest(transport, state, options, message, send);
        }

        if (isJsonRpcNotification(message) && message.method === 'notifications/cancelled') {
          const requestId = message.params?.requestId;
          if (typeof requestId === 'string' || typeof requestId === 'number') {
            settle(state, requestId, cancel);
          }
        }

        return send(message);
      };
    });
  }

  if (transport.onmessage) {
    fill(transport, 'onmessage', originalOnMessage => {
      return function (this: MCPTransport, message: unknown, ...restArgs: unknown[]) {
        if (isJsonRpcResponse(message) && message.id !== null) {
          updateServerInfo(state, message.id, message.result);
          settle(state, message.id, pending => applyResponse(state, pending, message.result, message.error));
        }
        return (originalOnMessage as (...args: unknown[]) => unknown).call(this, message, ...restArgs);
      };
    });
  }

  if (transport.onclose) {
    fill(transport, 'onclose', originalOnClose => {
      return function (this: MCPTransport, ...args: unknown[]) {
        for (const id of state.pending.keys()) {
          settle(state, id, cancel);
        }
        return (originalOnClose as (...args: unknown[]) => unknown).call(this, ...args);
      };
    });
  }
}
