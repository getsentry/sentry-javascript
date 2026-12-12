import { captureException } from '../../exports';
import { SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN } from '../../semanticAttributes';
import { SPAN_STATUS_ERROR } from '../../tracing';
import { startSpan, startSpanManual } from '../../tracing/trace';
import type { Span, SpanAttributeValue } from '../../types/span';
import {
  GEN_AI_OPERATION_NAME,
  GEN_AI_REQUEST_AVAILABLE_TOOLS,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_REQUEST_TOP_K,
  GEN_AI_REQUEST_TOP_P,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TOOL_CALLS,
  GEN_AI_SYSTEM,
} from '@sentry/conventions/attributes';
import type { InstrumentedMethodEntry } from '../ai/utils';
import { resolveAIRecordingOptions, shouldEnableTruncation } from '../ai/utils';
import { COHERE_METHOD_REGISTRY, COHERE_SYSTEM_NAME } from './constants';
import type { CohereOptions, CohereChatResponse, CohereResponse } from './types';
import { messagesFromParams, setMessagesAttribute, setTokenUsageFromMeta } from './utils';

// Methods that have already been wrapped so instrumenting the same client twice is a no-op.
const INSTRUMENTED_METHODS = new WeakSet<object>();

/**
 * Extract request attributes from method arguments.
 */
export function extractRequestAttributes(
  args: unknown[],
  operationName: string,
): Record<string, unknown> {
  const attributes: Record<string, unknown> = {
    [GEN_AI_SYSTEM]: COHERE_SYSTEM_NAME,
    [GEN_AI_OPERATION_NAME]: operationName,
    [SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN]: 'auto.ai.cohere',
  };

  if (args.length > 0 && typeof args[0] === 'object' && args[0] !== null) {
    const params = args[0] as Record<string, unknown>;

    attributes[GEN_AI_REQUEST_MODEL] = params.model ?? 'unknown';

    if ('temperature' in params) attributes[GEN_AI_REQUEST_TEMPERATURE] = params.temperature;
    if ('maxTokens' in params) attributes[GEN_AI_REQUEST_MAX_TOKENS] = params.maxTokens;
    // Cohere uses `p` for top-p and `k` for top-k
    if ('p' in params) attributes[GEN_AI_REQUEST_TOP_P] = params.p;
    if ('k' in params) attributes[GEN_AI_REQUEST_TOP_K] = params.k;

    if (Array.isArray(params.tools) && params.tools.length > 0) {
      attributes[GEN_AI_REQUEST_AVAILABLE_TOOLS] = JSON.stringify(params.tools);
    }
  } else {
    attributes[GEN_AI_REQUEST_MODEL] = 'unknown';
  }

  return attributes;
}

/**
 * Add private request attributes. Only recorded when recordInputs is true.
 */
export function addPrivateRequestAttributes(
  span: Span,
  params: Record<string, unknown>,
  enableTruncation: boolean,
): void {
  const messages = messagesFromParams(params);
  setMessagesAttribute(span, messages, enableTruncation);
}

/**
 * Add response attributes to a span. Public metadata is always set;
 * content is gated behind recordOutputs.
 */
export function addResponseAttributes(span: Span, response: CohereResponse, recordOutputs?: boolean): void {
  if (!response || typeof response !== 'object') return;

  setTokenUsageFromMeta(span, response);

  if (recordOutputs) {
    const chatResponse = response as CohereChatResponse;

    if (typeof chatResponse.text === 'string') {
      span.setAttribute(GEN_AI_RESPONSE_TEXT, chatResponse.text);
    }

    if (Array.isArray(chatResponse.tool_calls) && chatResponse.tool_calls.length > 0) {
      span.setAttribute(GEN_AI_RESPONSE_TOOL_CALLS, JSON.stringify(chatResponse.tool_calls));
    }
  }
}

/**
 * Instrument a single Cohere method with a Sentry span.
 */
function instrumentMethod<T extends unknown[], R>(
  originalMethod: (...args: T) => R | Promise<R>,
  methodPath: string,
  instrumentedMethod: InstrumentedMethodEntry,
  context: unknown,
  options: CohereOptions,
): (...args: T) => R | Promise<R> {
  return new Proxy(originalMethod, {
    apply(target, thisArg, args: T): R | Promise<R> {
      const invocationThis = thisArg !== undefined ? thisArg : context;
      const operationName = instrumentedMethod.operation || 'unknown';
      const requestAttributes = extractRequestAttributes(args, operationName);
      const model = requestAttributes[GEN_AI_REQUEST_MODEL] ?? 'unknown';
      const params = typeof args[0] === 'object' && args[0] !== null ? (args[0] as Record<string, unknown>) : undefined;

      const spanConfig = {
        name: `${operationName} ${model}`,
        op: `gen_ai.${operationName}`,
        attributes: requestAttributes as Record<string, SpanAttributeValue>,
      };

      if (instrumentedMethod.streaming) {
        return startSpanManual(spanConfig, async (span: Span) => {
          try {
            if (options.recordInputs && params) {
              addPrivateRequestAttributes(span, params, shouldEnableTruncation(options.enableTruncation));
            }
            // The stream itself is returned; callers consume it via async iteration.
            // We end the span after the stream reference is returned so the span lifetime
            // matches the entire streaming operation from the caller's perspective.
            const stream = await target.apply(invocationThis, args);
            span.end();
            return stream as R;
          } catch (error) {
            span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
            captureException(error, {
              mechanism: { handled: false, type: 'auto.ai.cohere', data: { function: methodPath } },
            });
            span.end();
            throw error;
          }
        });
      }

      return startSpan(spanConfig, span => {
        if (options.recordInputs && params) {
          addPrivateRequestAttributes(span, params, shouldEnableTruncation(options.enableTruncation));
        }

        const result = target.apply(invocationThis, args) as Promise<R>;

        return result.then(
          response => {
            addResponseAttributes(span, response as CohereResponse, options.recordOutputs);
            return response;
          },
          error => {
            captureException(error, {
              mechanism: { handled: false, type: 'auto.ai.cohere', data: { function: methodPath } },
            });
            throw error;
          },
        );
      });
    },
  });
}

/**
 * Instrument the Cohere client's methods in place.
 *
 * The Cohere SDK exposes top-level methods directly on the client instance
 * (`client.chat`, `client.embed`, `client.rerank`). We wrap them in-place on
 * the instance rather than wrapping the client in a Proxy to stay transparent
 * to private-field access inside the SDK.
 *
 * @template T - The type of the client
 * @param client - The Cohere client to instrument
 * @param options - Optional configuration for recording inputs and outputs
 * @returns The same client instance, now instrumented
 *
 * @example
 * ```typescript
 * import { CohereClient } from 'cohere-ai';
 * import { instrumentCohereClient } from '@sentry/node';
 *
 * const cohere = new CohereClient({ token: process.env.COHERE_API_KEY });
 * instrumentCohereClient(cohere);
 *
 * const response = await cohere.chat({ model: 'command-r-plus', message: 'Hello' });
 * ```
 */
export function instrumentCohereClient<T extends object>(client: T, options?: CohereOptions): T {
  const resolvedOptions = resolveAIRecordingOptions(options);

  for (const methodPath of Object.keys(COHERE_METHOD_REGISTRY) as Array<keyof typeof COHERE_METHOD_REGISTRY>) {
    const owner = client as Record<string, unknown>;
    const methodName = methodPath; // All Cohere methods are top-level (no dot-paths)

    if (typeof owner[methodName] !== 'function') {
      continue;
    }

    const originalMethod = owner[methodName] as (...args: unknown[]) => unknown;
    if (INSTRUMENTED_METHODS.has(originalMethod)) {
      continue;
    }

    const instrumented = instrumentMethod(
      originalMethod,
      methodPath,
      COHERE_METHOD_REGISTRY[methodPath],
      owner,
      resolvedOptions,
    );
    INSTRUMENTED_METHODS.add(instrumented);
    owner[methodName] = instrumented;
  }

  return client;
}
