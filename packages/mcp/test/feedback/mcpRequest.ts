import { getIsolationScope } from '@sentry/core';

/**
 * Runs `call` like core's MCP transport runs a request: with a new `mcpRequest` for `server` on the isolation scope.
 * The default async context strategy shares one isolation scope, so the request's `mcpRequest` is removed afterwards.
 */
export async function asMcpRequest<T>(server: object, call: () => T): Promise<Awaited<T>> {
  const scope = getIsolationScope();
  scope.setSDKProcessingMetadata({ mcpRequest: { server } });
  try {
    return await call();
  } finally {
    scope.setSDKProcessingMetadata({ mcpRequest: undefined });
  }
}

/**
 * Runs a tool callback like `wrapMcpServerWithSentry` does: recording on the request that it ran, and what it threw.
 */
export async function runToolCallback(callback: () => unknown): Promise<unknown> {
  const request = getIsolationScope().getScopeData().sdkProcessingMetadata['mcpRequest'] as
    | Record<string, unknown>
    | undefined;
  const toolCall: { thrown?: unknown } = {};
  if (request) {
    request['toolCall'] = toolCall;
  }

  try {
    return await callback();
  } catch (error) {
    toolCall.thrown = error;
    throw error;
  }
}
