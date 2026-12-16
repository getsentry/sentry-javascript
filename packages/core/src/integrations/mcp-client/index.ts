import {
  ERROR_TYPE,
  GEN_AI_OPERATION_NAME,
  GEN_AI_TOOL_NAME,
  JSONRPC_REQUEST_ID,
  MCP_METHOD_NAME,
  MCP_PROTOCOL_VERSION,
  MCP_SESSION_ID,
  MCP_TOOL_RESULT_IS_ERROR,
  MCP_TRANSPORT,
  NETWORK_TRANSPORT,
  RPC_RESPONSE_STATUS_CODE,
  SENTRY_OP,
  SENTRY_ORIGIN,
  SERVER_ADDRESS,
  SERVER_PORT,
} from '@sentry/conventions/attributes';
import { getClient } from '../../currentScopes';
import { SPAN_STATUS_ERROR } from '../../tracing';
import { hasSpanStreamingEnabled } from '../../tracing/spans/hasSpanStreamingEnabled';
import { startSpan } from '../../tracing/trace';
import type { Span } from '../../types/span';
import { isObjectLike } from '../../utils/is';
import { fill } from '../../utils/object';
import { shouldPropagateTraceForUrl } from '../../utils/tracePropagationTargets';
import { extractTargetInfo, getRequestArguments } from '../mcp-server/methodConfig';
import { filterMcpPiiFromSpanData } from '../mcp-server/piiFiltering';
import { extractPromptResultAttributes, extractToolResultAttributes } from '../mcp-server/resultExtraction';
import { buildServerAttributesFromInfo, getTransportTypes } from '../mcp-server/sessionExtraction';
import { injectMcpTraceContext } from '../mcp-server/tracePropagation';
import { resolveMcpOptions } from '../mcp-server/transport';
import type { MCPTransport, PartyInfo, ResolvedMcpOptions } from '../mcp-server/types';

const MCP_CLIENT_OP = 'mcp.client';
const MCP_CLIENT_ORIGIN = 'auto.mcp.mcp_client';

/** Options for {@link wrapMcpClientWithSentry}. */
export interface McpClientWrapperOptions {
  /** Whether to record request arguments on spans. Defaults to `dataCollection.mcp.inputs`. */
  recordInputs?: boolean;
  /** Whether to record tool and prompt results on spans. Defaults to `dataCollection.mcp.outputs`. */
  recordOutputs?: boolean;
}

interface McpRequest {
  method: string;
  params?: Record<string, unknown>;
}

interface McpClientInstance {
  request: (request: McpRequest, ...rest: unknown[]) => Promise<unknown>;
  transport?: MCPTransport & { protocolVersion?: unknown; _url?: unknown };
  getServerVersion?: () => PartyInfo | undefined;
  _requestMessageId?: unknown;
}

const wrappedClients = new WeakSet<object>();

/**
 * Wraps an MCP client instance from `@modelcontextprotocol/sdk` v1 so that every request it sends gets an `mcp.client`
 * span, and carries the active trace in `params._meta` for the server to continue.
 *
 * Calling it more than once on the same instance has no effect.
 */
export function wrapMcpClientWithSentry<C extends object>(mcpClientInstance: C, options?: McpClientWrapperOptions): C {
  if (
    wrappedClients.has(mcpClientInstance) ||
    typeof (mcpClientInstance as { request?: unknown }).request !== 'function'
  ) {
    return mcpClientInstance;
  }
  wrappedClients.add(mcpClientInstance);

  const client = mcpClientInstance as unknown as McpClientInstance;
  const wrapperOptions: McpClientWrapperOptions = { ...options };

  fill(client, 'request', (originalRequest: McpClientInstance['request']) => {
    return function (this: McpClientInstance, request: McpRequest, ...rest: unknown[]): Promise<unknown> {
      if (!isObjectLike(request) || typeof request.method !== 'string') {
        return originalRequest.call(this, request, ...rest);
      }

      const capturePolicy = resolveMcpOptions(wrapperOptions);
      const transport = this.transport;
      const url = getTransportUrl(transport);
      const { name, attributes } = buildClientSpanConfig(this, request, transport, url, capturePolicy);

      return startSpan({ name, attributes }, span => {
        const outgoing = shouldPropagate(url) ? injectMcpTraceContext(request) : request;
        const response: Promise<unknown> = originalRequest.call(this, outgoing, ...rest);
        return response.then(
          (result: unknown) => {
            applyResultToSpan(span, request.method, result, capturePolicy);
            return result;
          },
          (error: unknown) => {
            applyErrorToSpan(span, error);
            throw error;
          },
        );
      });
    };
  });

  return mcpClientInstance;
}

function buildClientSpanConfig(
  client: McpClientInstance,
  request: McpRequest,
  transport: McpClientInstance['transport'],
  url: URL | undefined,
  capturePolicy: ResolvedMcpOptions,
): { name: string; attributes: Record<string, string | number> } {
  const { method } = request;
  const params = request.params || {};
  const sentryClient = getClient();

  const targetInfo = extractTargetInfo(method, params);
  const spanStreamingEnabled = !!sentryClient && hasSpanStreamingEnabled(sentryClient);
  const target = spanStreamingEnabled && !targetInfo.targetIsLowCardinality ? undefined : targetInfo.target;
  const { mcpTransport, networkTransport } = getTransportTypes(transport as MCPTransport);
  const requestId = client._requestMessageId;
  const sessionId = transport?.sessionId;
  const protocolVersion = transport?.protocolVersion;
  const port = url && (url.port || (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : ''));

  const rawAttributes: Record<string, string | number> = {
    [SENTRY_OP]: MCP_CLIENT_OP,
    [SENTRY_ORIGIN]: MCP_CLIENT_ORIGIN,
    [MCP_METHOD_NAME]: method,
    [MCP_TRANSPORT]: mcpTransport,
    [NETWORK_TRANSPORT]: networkTransport,
    ...(typeof requestId === 'number' && { [JSONRPC_REQUEST_ID]: String(requestId) }),
    ...(typeof sessionId === 'string' && { [MCP_SESSION_ID]: sessionId }),
    ...(typeof protocolVersion === 'string' && { [MCP_PROTOCOL_VERSION]: protocolVersion }),
    ...(url && { [SERVER_ADDRESS]: url.hostname }),
    ...(port && { [SERVER_PORT]: Number(port) }),
    ...buildServerAttributesFromInfo(client.getServerVersion?.()),
    ...(method === 'tools/call' && { [GEN_AI_OPERATION_NAME]: 'execute_tool' }),
    ...(method === 'tools/call' && targetInfo.target && { [GEN_AI_TOOL_NAME]: targetInfo.target }),
    ...targetInfo.attributes,
    ...(capturePolicy.recordInputs ? getRequestArguments(method, params) : {}),
  };

  const userInfo = Boolean(sentryClient?.getDataCollectionOptions().userInfo);
  return {
    name: target ? `${method} ${target}` : method,
    attributes: filterMcpPiiFromSpanData(rawAttributes, userInfo) as Record<string, string | number>,
  };
}

function applyResultToSpan(span: Span, method: string, result: unknown, capturePolicy: ResolvedMcpOptions): void {
  if (method === 'initialize') {
    const initializeResult = isObjectLike(result) ? result : {};
    span.setAttributes(buildServerAttributesFromInfo(initializeResult.serverInfo as PartyInfo | undefined));
    if (typeof initializeResult.protocolVersion === 'string') {
      span.setAttribute(MCP_PROTOCOL_VERSION, initializeResult.protocolVersion);
    }
  } else if (method === 'tools/call') {
    const toolAttributes = extractToolResultAttributes(result, capturePolicy.recordOutputs);
    span.setAttributes(toolAttributes);
    // oxlint-disable-next-line typescript/no-deprecated -- Same tool result attribute as the MCP server spans.
    if (toolAttributes[MCP_TOOL_RESULT_IS_ERROR] === true) {
      span.setAttribute(ERROR_TYPE, 'tool_error');
      span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
    }
  } else if (method === 'prompts/get') {
    span.setAttributes(extractPromptResultAttributes(result, capturePolicy.recordOutputs));
  }
}

function applyErrorToSpan(span: Span, error: unknown): void {
  const code = isObjectLike(error) && typeof error.code === 'number' ? error.code : undefined;
  if (code !== undefined) {
    span.setAttribute(RPC_RESPONSE_STATUS_CODE, String(code));
  }
  span.setAttribute(ERROR_TYPE, code !== undefined ? String(code) : error instanceof Error ? error.name : '_OTHER');
  span.setStatus({ code: SPAN_STATUS_ERROR, message: error instanceof Error ? error.message : 'internal_error' });
}

// `StreamableHTTPClientTransport` and `SSEClientTransport` keep the server URL in `_url`. Other transports, such as
// stdio and in-memory, have no URL.
function getTransportUrl(transport: McpClientInstance['transport']): URL | undefined {
  const url = transport?._url;
  return url instanceof URL ? url : undefined;
}

function shouldPropagate(url: URL | undefined): boolean {
  if (!url) {
    return true;
  }
  return shouldPropagateTraceForUrl(url.href, getClient()?.getOptions().tracePropagationTargets);
}
