import type { Client } from '@sentry/core';
import { debug, fill, getClient, isObjectLike } from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';
import type { RegisteredFeedbackTool } from './captureFeedback';
import { formatFeedbackHint, getMcpRequest, isFeedbackAvailable, isFeedbackToolVisible } from './captureFeedback';

/**
 * A tool result with `isError: true`.
 */
export interface ToolErrorResult {
  isError: true;
  content: unknown[];
  [key: string]: unknown;
}

/**
 * What `errorHints` gets for a tool call that failed.
 */
export interface ErrorHintContext {
  toolName: string;
  /**
   * The error result the client gets: the one the tool returned, or the one the MCP SDK built from a thrown error.
   */
  response: ToolErrorResult;
  /**
   * Exceptions captured with `captureException` while the call ran, then the error the tool threw, oldest first.
   * Empty when the tool returned the error result without throwing or capturing one.
   */
  errors: unknown[];
}

/**
 * Decides whether a failed tool call points the agent at the feedback tool. Return a string to word the hint's
 * condition, as `feedbackHint(condition)` does, `true` for the default condition, or `false` or an empty string for
 * no hint.
 */
export type ErrorHintFilter = (context: ErrorHintContext) => boolean | string;

type ToolCallback = (...args: unknown[]) => unknown;

// Client errors per the MCP conventions; mirrors `isJsonRpcServerError` in `@sentry/core`'s MCP integration.
const JSON_RPC_CLIENT_ERROR_CODES = new Set([-32700, -32600, -32601, -32602, -32002]);

const hintRequestHandlers = new WeakSet<ToolCallback>();
const recordingClients = new WeakSet<Client>();
// Keyed by the `toolCall` that `wrapMcpServerWithSentry` puts on each request's `mcpRequest`.
const capturedErrors = new WeakMap<object, Set<unknown>>();

/**
 * The default `errorHints` filter. Hints on error results the tool returned without throwing or capturing an error,
 * and on errors unless the last one is an upstream HTTP 4xx or a JSON-RPC client error, which are not the server's to
 * fix.
 *
 * @example
 * ```ts
 * mcpFeedbackIntegration({
 *   errorHints: context => shouldHintFeedback(context) && !(context.errors.at(-1) instanceof CustomError),
 * });
 * ```
 */
export function shouldHintFeedback({ errors }: ErrorHintContext): boolean {
  const error = errors[errors.length - 1];
  if (!isObjectLike(error)) {
    return true;
  }

  const response = error['response'];
  const status = error['status'] ?? error['statusCode'] ?? (isObjectLike(response) ? response['status'] : undefined);
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return false;
  }

  const code = error['code'];

  return !(typeof code === 'number' && JSON_RPC_CLIENT_ERROR_CODES.has(code));
}

/**
 * Adds the feedback hint to the errors of every other tool on the server, registered before or after.
 * The hint goes into the error result the client gets; thrown errors are not modified.
 * Does nothing without a server, or when `errorHints` is `false`. Needs the server to be wrapped with
 * `wrapMcpServerWithSentry`, which records each tool call on its request.
 */
export function addErrorHints(
  feedbackTool: RegisteredFeedbackTool,
  errorHints: boolean | ErrorHintFilter | undefined,
): void {
  const server = feedbackTool.server as Record<string, unknown> | undefined;
  if (!server || errorHints === false) {
    return;
  }

  const feedbackToolName = feedbackTool.name;
  const filter: ErrorHintFilter = typeof errorHints === 'function' ? errorHints : shouldHintFeedback;
  // Every hint ends with this, so a failure that already has one (written by the tool) gets no second one.
  const hintMarker = `with \`${feedbackToolName}\``;
  // Checked per failure, since on Cloudflare the client only exists inside a request, and the feedback tool can be
  // registered or disabled after this runs.
  const shouldHint: ErrorHintFilter = context =>
    context.toolName !== feedbackToolName &&
    isFeedbackAvailable() &&
    isFeedbackToolVisible(server, feedbackToolName) &&
    !mentions(context.response, hintMarker) &&
    filter(context);
  const formatHint = (condition?: string): string =>
    formatFeedbackHint(feedbackToolName, feedbackTool.recipient, condition);
  wrapToolCallHandler(server, formatHint, shouldHint);

  for (const method of ['registerTool', 'tool']) {
    if (typeof server[method] !== 'function') {
      continue;
    }

    fill(server, method, (original: ToolCallback) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        const registered = original.apply(this, args);
        // The SDK sets its `tools/call` handler when the first tool is registered.
        wrapToolCallHandler(server, formatHint, shouldHint);

        return registered;
      };
    });
  }
}

/**
 * Wraps the SDK's `tools/call` handler, so every error result the client gets ends with the hint. Appending after the
 * SDK keeps its own changes to the result, such as its text for `structuredContent`.
 */
function wrapToolCallHandler(
  server: Record<string, unknown>,
  formatHint: (condition?: string) => string,
  shouldHint: ErrorHintFilter,
): void {
  const handlers = getRequestHandlers(server);
  const handler: unknown = handlers?.get('tools/call');
  if (!handlers || typeof handler !== 'function' || hintRequestHandlers.has(handler as ToolCallback)) {
    return;
  }

  let warned = false;
  const wrapped = async function (this: unknown, request: unknown, context: unknown): Promise<unknown> {
    recordCapturedErrors();
    const result = await (handler as ToolCallback).call(this, request, context);
    const mcpRequest = getMcpRequest();
    if (!mcpRequest && !warned) {
      warned = true;
      DEBUG_BUILD && debug.warn('[MCP] Feedback hints need the server to be wrapped with `wrapMcpServerWithSentry`.');
    }
    // Set by `wrapMcpServerWithSentry` once the tool's callback runs: unknown or disabled tools and invalid arguments are
    // the client's to fix.
    const toolCall = mcpRequest?.['toolCall'];
    if (!isObjectLike(toolCall) || !isErrorResult(result)) {
      return result;
    }

    // A thrown error is usually captured already; this adds it when the capture failed.
    const errors = new Set(capturedErrors.get(toolCall));
    if ('thrown' in toolCall) {
      errors.add(toolCall['thrown']);
    }

    let decision: boolean | string;
    try {
      decision = shouldHint({ toolName: getToolName(request), response: result, errors: [...errors] });
    } catch {
      // A throwing filter, or a throwing getter it reads, must not replace the tool's result.
      return result;
    }

    if (!decision) {
      return result;
    }

    return withHint(result, formatHint(typeof decision === 'string' ? decision : undefined));
  };
  hintRequestHandlers.add(wrapped);
  handlers.set('tools/call', wrapped);
}

/**
 * Registered on first use per client, so it also covers a feedback tool added before `Sentry.init()`.
 */
function recordCapturedErrors(): void {
  const client = getClient();
  if (!client || recordingClients.has(client)) {
    return;
  }

  recordingClients.add(client);
  client.on('beforeCaptureException', exception => {
    const toolCall = getMcpRequest()?.['toolCall'];
    if (!isObjectLike(toolCall)) {
      return;
    }

    const errors = capturedErrors.get(toolCall);
    if (errors) {
      errors.add(exception);
    } else {
      capturedErrors.set(toolCall, new Set([exception]));
    }
  });
}

function getRequestHandlers(server: Record<string, unknown>): Map<string, unknown> | undefined {
  const protocol = server['server'];
  // Private in both MCP SDKs.
  const handlers: unknown = isObjectLike(protocol) ? protocol['_requestHandlers'] : undefined;

  return handlers instanceof Map ? handlers : undefined;
}

function withHint(result: ToolErrorResult, hint: string): ToolErrorResult {
  return { ...result, content: [...result.content, { type: 'text', text: hint }] };
}

function getToolName(request: unknown): string {
  const params = isObjectLike(request) ? request['params'] : undefined;
  const name = isObjectLike(params) ? params['name'] : undefined;

  return typeof name === 'string' ? name : '';
}

function mentions(result: ToolErrorResult, text: string): boolean {
  return result.content.some(
    block => isObjectLike(block) && typeof block['text'] === 'string' && block['text'].includes(text),
  );
}

function isErrorResult(result: unknown): result is ToolErrorResult {
  return isObjectLike(result) && result['isError'] === true && Array.isArray(result['content']);
}
