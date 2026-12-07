import { debug, fill, isError, isObjectLike } from '@sentry/core';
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
 * Decides whether a failed tool call points the agent at the feedback tool.
 * `failure` is the error the tool threw, or the error result it returned.
 */
export type ErrorHintFilter = (toolName: string, failure: Error | ToolErrorResult) => boolean;

type ToolCallback = (...args: unknown[]) => unknown;

// Client errors per the MCP conventions; mirrors `isJsonRpcServerError` in `@sentry/core`'s MCP integration.
const JSON_RPC_CLIENT_ERROR_CODES = new Set([-32700, -32600, -32601, -32602, -32002]);

const hintRequestHandlers = new WeakSet<ToolCallback>();

/**
 * The default `errorHints` filter. Skips upstream HTTP 4xx and JSON-RPC client errors, which are not the server's to fix.
 *
 * @example
 * ```ts
 * addFeedbackTool(server, {
 *   errorHints: (toolName, failure) => shouldHintFeedback(failure) && !(failure instanceof CustomError),
 * });
 * ```
 */
export function shouldHintFeedback(failure: unknown): boolean {
  if (!isObjectLike(failure)) {
    return true;
  }

  const response = failure['response'];
  const status =
    failure['status'] ?? failure['statusCode'] ?? (isObjectLike(response) ? response['status'] : undefined);
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return false;
  }

  const code = failure['code'];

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
  const filterFailure: ErrorHintFilter =
    typeof errorHints === 'function' ? errorHints : (_toolName, failure) => shouldHintFeedback(failure);
  // Every hint ends with this, so a failure that already has one (written by the tool) gets no second one.
  const hintMarker = `with \`${feedbackToolName}\``;
  // Checked per failure, since on Cloudflare the client only exists inside a request, and the feedback tool can be
  // registered or disabled after this runs.
  const shouldHint: ErrorHintFilter = (toolName, failure) =>
    toolName !== feedbackToolName &&
    isFeedbackAvailable() &&
    isFeedbackToolVisible(server, feedbackToolName) &&
    !mentions(failure, hintMarker) &&
    filterFailure(toolName, failure);
  const hint = formatFeedbackHint(feedbackToolName, feedbackTool.recipient);
  wrapToolCallHandler(server, hint, shouldHint);

  for (const method of ['registerTool', 'tool']) {
    if (typeof server[method] !== 'function') {
      continue;
    }

    fill(server, method, (original: ToolCallback) => {
      return function (this: unknown, ...args: unknown[]): unknown {
        const registered = original.apply(this, args);
        // The SDK sets its `tools/call` handler when the first tool is registered.
        wrapToolCallHandler(server, hint, shouldHint);

        return registered;
      };
    });
  }
}

/**
 * Wraps the SDK's `tools/call` handler, so every error result the client gets ends with the hint. Appending after the
 * SDK keeps its own changes to the result, such as its text for `structuredContent`.
 */
function wrapToolCallHandler(server: Record<string, unknown>, hint: string, shouldHint: ErrorHintFilter): void {
  const handlers = getRequestHandlers(server);
  const handler: unknown = handlers?.get('tools/call');
  if (!handlers || typeof handler !== 'function' || hintRequestHandlers.has(handler as ToolCallback)) {
    return;
  }

  let warned = false;
  const wrapped = async function (this: unknown, request: unknown, context: unknown): Promise<unknown> {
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

    try {
      const failure = 'thrown' in toolCall ? toError(toolCall['thrown']) : result;
      if (!shouldHint(getToolName(request), failure)) {
        return result;
      }
    } catch {
      // A throwing `message` getter, `toString` or filter must not replace the tool's result.
      return result;
    }

    return withHint(result, hint);
  };
  hintRequestHandlers.add(wrapped);
  handlers.set('tools/call', wrapped);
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

/**
 * Turns a thrown non-Error into an Error for the `errorHints` filter, keeping fields like `status` and `code` it reads.
 */
function toError(thrown: unknown): Error {
  if (isError(thrown)) {
    return thrown;
  }

  return Object.assign(new Error(String(thrown)), isObjectLike(thrown) ? thrown : undefined, { cause: thrown });
}

function mentions(failure: Error | ToolErrorResult, text: string): boolean {
  if (isError(failure)) {
    return failure.message.includes(text);
  }

  return failure.content.some(
    block => isObjectLike(block) && typeof block['text'] === 'string' && block['text'].includes(text),
  );
}

function isErrorResult(result: unknown): result is ToolErrorResult {
  return isObjectLike(result) && result['isError'] === true && Array.isArray(result['content']);
}
