import { fill } from '../../utils/object';
import { wrapAllMCPHandlers, wrapExistingHandlers } from './handlers';
import { wrapTransportError, wrapTransportOnClose, wrapTransportOnMessage, wrapTransportSend } from './transport';
import type { MCPServerInstance, McpServerWrapperOptions, MCPTransport } from './types';
import { interceptTransportStart } from './transportStart';
import { hookUpstreamInstrumentation } from './upstreamInstrumentation';
import { validateMcpServerInstance } from './validation';
import { notifyMcpServerWrapped } from './wrappedServers';

/**
 * Maps each wrapped MCP server instance to the mutable instrumentation options that the transport
 * instrumentation reads (per message). Prevents double-wrapping while still letting a later
 * `wrapMcpServerWithSentry` fill in options left unset by an earlier wrap — e.g. an auto-wrap at
 * construction installs no explicit options, so a manual override still applies.
 * @internal
 */
const wrappedMcpServerOptions = new WeakMap<object, McpServerWrapperOptions>();

/**
 * Fill in options not explicitly set by an earlier wrap. Only unset fields are written, so
 * the first explicit value wins, but an auto-wrap that set no options still
 * yields to a later manual override. Mutating the stored object updates the live transport
 * instrumentation, which reads it per message.
 */
/** Copies options a later wrap call sets that the first call left unset. */
export function applyMissingMcpOptions(
  target: McpServerWrapperOptions,
  source: McpServerWrapperOptions | undefined,
): void {
  if (!source) {
    return;
  }
  if (target.recordInputs === undefined && source.recordInputs !== undefined) {
    target.recordInputs = source.recordInputs;
  }
  if (target.recordOutputs === undefined && source.recordOutputs !== undefined) {
    target.recordOutputs = source.recordOutputs;
  }
  if (target.getOAuthClientName === undefined && source.getOAuthClientName !== undefined) {
    target.getOAuthClientName = source.getOAuthClientName;
  }
}

function instrumentTransport(
  server: MCPServerInstance,
  transport: MCPTransport,
  options: McpServerWrapperOptions,
  hasUpstreamInstrumentation: boolean,
): void {
  wrapTransportOnMessage(transport, options, hasUpstreamInstrumentation, server);
  wrapTransportSend(transport, options, hasUpstreamInstrumentation);
  wrapTransportOnClose(transport);
  wrapTransportError(transport);
}

/**
 * Wraps an MCP Server instance with Sentry instrumentation.
 *
 * Compatible with versions `^1.9.0` of the `@modelcontextprotocol/sdk` package (legacy `tool`/`resource`/`prompt` API)
 * and `@modelcontextprotocol/server` version 2.x (`registerTool`/`registerResource`/`registerPrompt` API).
 * Automatically instruments transport methods and handler functions for comprehensive monitoring.
 *
 * Both call orderings are supported: wrapping before or after registering tools, resources,
 * and prompts. Sentry patches the registration methods for future handlers and retroactively
 * wraps any already-registered ones. Wrapping at construction time is recommended by
 * convention (consistent with other SDK integrations), but is not required.
 *
 * Calling this more than once on the same instance never patches it twice. Options behave like a
 * snapshot from the first *explicit* wrap: the first value set for each option wins,
 * but a field left unset can still be filled by a later call. So when the SDK auto-wraps
 * the server at construction (via the `mcpServer` integration) with no explicit options, a later
 * manual `wrapMcpServerWithSentry(server, { recordInputs, recordOutputs })` still applies.
 *
 * @example
 * ```typescript
 * import * as Sentry from '@sentry/core';
 * import { McpServer } from '@modelcontextprotocol/server';
 * import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
 *
 * // Wrap first, then register tools — this is the correct order
 * const server = Sentry.wrapMcpServerWithSentry(
 *   new McpServer({ name: "my-server", version: "1.0.0" })
 * );
 *
 * server.registerTool('my-tool', schema, handler);
 *
 * // Explicitly control input/output capture
 * const server = Sentry.wrapMcpServerWithSentry(
 *   new McpServer({ name: "my-server", version: "1.0.0" }),
 *   { recordInputs: true, recordOutputs: false }
 * );
 *
 * const transport = new NodeStreamableHTTPServerTransport();
 * await server.connect(transport);
 * ```
 *
 * @example
 * ```typescript
 * // Read application-defined metadata supplied by the authentication middleware.
 * const server = Sentry.wrapMcpServerWithSentry(mcpServer, {
 *   getOAuthClientName: authInfo => {
 *     const name = authInfo?.extra?.clientName;
 *     return typeof name === 'string' ? name : undefined;
 *   },
 * });
 * ```
 *
 * @param mcpServerInstance - MCP server instance to instrument
 * @param options - Optional configuration for recording inputs/outputs and OAuth client attribution
 * @returns Instrumented server instance (same reference)
 */
export function wrapMcpServerWithSentry<S extends object>(mcpServerInstance: S, options?: McpServerWrapperOptions): S {
  const existingOptions = wrappedMcpServerOptions.get(mcpServerInstance);
  if (existingOptions) {
    applyMissingMcpOptions(existingOptions, options);
    return mcpServerInstance;
  }

  if (!validateMcpServerInstance(mcpServerInstance)) {
    return mcpServerInstance;
  }

  const serverInstance = mcpServerInstance as MCPServerInstance;
  const wrapperOptions: McpServerWrapperOptions = { ...options };
  wrappedMcpServerOptions.set(mcpServerInstance, wrapperOptions);
  const hasUpstreamInstrumentation = hookUpstreamInstrumentation(serverInstance);

  fill(serverInstance, 'connect', originalConnect => {
    return async function (this: MCPServerInstance, transport: MCPTransport, ...restArgs: unknown[]) {
      let isTransportInstrumented = false;
      const instrumentTransportOnce = (): void => {
        if (isTransportInstrumented) {
          return;
        }

        isTransportInstrumented = true;
        instrumentTransport(serverInstance, transport, wrapperOptions, hasUpstreamInstrumentation);
      };
      const restoreStart = interceptTransportStart(transport, instrumentTransportOnce);

      try {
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

  // A server connected before the wrap never runs the patched `connect`, so its transport is instrumented here.
  const connectedTransport = (serverInstance as { server?: { transport?: MCPTransport } }).server?.transport;
  if (connectedTransport) {
    instrumentTransport(serverInstance, connectedTransport, wrapperOptions, hasUpstreamInstrumentation);
  }

  wrapAllMCPHandlers(serverInstance);

  wrapExistingHandlers(serverInstance);

  notifyMcpServerWrapped(mcpServerInstance);

  return mcpServerInstance;
}
