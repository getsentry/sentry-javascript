import { fill } from '../../utils/object';
import { applyMissingMcpOptions } from '../mcp-server';
import { interceptTransportStart } from '../mcp-server/transportStart';
import type { McpServerWrapperOptions, MCPTransport } from '../mcp-server/types';
import { instrumentMcpClientTransport } from './transport';

/** Options of {@link wrapMcpClientWithSentry}. */
export type McpClientWrapperOptions = Pick<McpServerWrapperOptions, 'recordInputs' | 'recordOutputs'>;

const wrappedMcpClientOptions = new WeakMap<object, McpClientWrapperOptions>();

function isMcpClientInstance(instance: unknown): instance is { connect: (transport: MCPTransport) => Promise<void> } {
  return (
    typeof instance === 'object' &&
    instance !== null &&
    typeof (instance as { connect?: unknown }).connect === 'function' &&
    typeof (instance as { callTool?: unknown }).callTool === 'function'
  );
}

/**
 * Wraps an MCP `Client` instance (`@modelcontextprotocol/client` 2.x or `@modelcontextprotocol/sdk` 1.x) with Sentry
 * instrumentation. Every request the client sends while a span is active gets an `mcp.client` span, and the trace
 * context is added to the request's `params._meta`, so a Sentry-instrumented MCP server continues the trace.
 *
 * Trace context is only sent to HTTP servers whose URL matches `tracePropagationTargets`. Transports without a URL,
 * such as stdio, always get it.
 *
 * The client must be wrapped before `connect()` is called. Calling this again on the same instance, e.g. after the
 * `mcpClient` integration wrapped it, only sets options the earlier call left unset.
 *
 * @param mcpClientInstance - MCP client instance to instrument
 * @param options - Optional configuration for recording inputs and outputs
 * @returns Instrumented client instance (same reference)
 */
export function wrapMcpClientWithSentry<C extends object>(mcpClientInstance: C, options?: McpClientWrapperOptions): C {
  const existingOptions = wrappedMcpClientOptions.get(mcpClientInstance);
  if (existingOptions) {
    applyMissingMcpOptions(existingOptions, options);
    return mcpClientInstance;
  }

  if (!isMcpClientInstance(mcpClientInstance)) {
    return mcpClientInstance;
  }

  const wrapperOptions: McpClientWrapperOptions = { ...options };
  wrappedMcpClientOptions.set(mcpClientInstance, wrapperOptions);

  fill(mcpClientInstance, 'connect', originalConnect => {
    return async function (this: unknown, transport: MCPTransport, ...restArgs: unknown[]) {
      let isTransportInstrumented = false;
      const instrumentTransportOnce = (): void => {
        if (!isTransportInstrumented) {
          isTransportInstrumented = true;
          instrumentMcpClientTransport(transport, wrapperOptions);
        }
      };
      const restoreStart = interceptTransportStart(transport, instrumentTransportOnce);

      try {
        // `connect()` sends `initialize` before it resolves, so the transport must already be instrumented by then.
        const result = await (originalConnect as (...args: unknown[]) => Promise<unknown>).call(
          this,
          transport,
          ...restArgs,
        );
        instrumentTransportOnce();
        return result;
      } finally {
        restoreStart();
      }
    };
  });

  return mcpClientInstance;
}
