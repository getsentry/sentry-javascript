import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { Integration, IntegrationFn, Span, SpanAttributeValue } from '@sentry/core';
import { getClient, hasSpanStreamingEnabled, startInactiveSpan } from '@sentry/core';
import { GEN_AI_PROVIDER_NAME, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { getGenAiSpanOp, getRequestSignal, markCancelledIfAborted, resolveGenAiCallRecording } from '../ai/core/utils';
import { wrapApiPromiseResponse } from '../ai/core/apiPromise';
import { type GenAiSpanResult, runGenAiSpanEnd, runGenAiSpanStart } from '../ai/core/span-hooks';
import { addRequestAttributes, extractRequestAttributes } from '../ai/openai';
import { instrumentStream } from '../ai/openai/streaming';
import type { OpenAiCallInfo, OpenAiOptions } from '../ai/openai/types';
import { addResponseAttributes } from '../ai/openai/utils';
import { shouldSkipAiProviderSpan } from '../ai/pi-ai/providers';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import { bindTracingChannelToSpan } from '../tracing-channel';

// The recording decision is made once, when the span starts, in the caller's async context.
type OpenAiChannelContext = OrchestrionChannelContext & {
  _sentryRecordOutputs?: boolean;
  _sentryOnSpanEnd?: (result: GenAiSpanResult<unknown>) => void;
};

/**
 * Describes a provider whose SDK uses the openai wire format (OpenAI itself, Groq, Together, ...),
 * so the span building, streaming and response parsing can all be reused from `ai/openai`.
 */
export interface OpenAiCompatibleProvider {
  /** Integration name; also the key used to skip double-wrapping when another provider drives the SDK. */
  integrationName: string;
  /** Value reported on `gen_ai.provider.name`. */
  providerName: string;
  /** Span origin, `auto.ai.<provider>`. */
  origin: string;
  /** The instrumented `module.name`s (from the orchestrion config's `getModuleNames`). */
  moduleNames: string[];
  /** The fully-qualified orchestrion channels this provider publishes to, by gen_ai operation. */
  channels: { chat: string; embeddings: string; decide?: string };
}

/**
 * Builds a diagnostics-channel integration for the OpenAI SDK or a compatible provider SDK. It subscribes to
 * the channels injected into the SDK's `create` methods, so it requires the Sentry runtime hook or bundler
 * plugin. Everything below the channel, from request and response attributes to streaming, is shared.
 */
export function createOpenAiCompatibleIntegration<T extends OpenAiCompatibleProvider>(
  provider: T,
): (options?: OpenAiOptions) => Integration & { name: T['integrationName'] } {
  function instrument(options: OpenAiOptions): void {
    for (const [operation, channel] of Object.entries(provider.channels)) {
      bindTracingChannelToSpan(
        diagnosticsChannel.tracingChannel<OpenAiChannelContext>(channel),
        data => createGenAiSpan(data, operation, provider, options),
        {
          beforeSpanEnd: (span, data) => {
            if ('error' in data) {
              markCancelledIfAborted(span, getRequestSignal(data.arguments?.[1]));
            }
            addResponseAttributes(span, data.result, !!data._sentryRecordOutputs, operation);
            data._sentryOnSpanEnd?.('error' in data ? { error: data.error } : { response: data.result });
          },
          deferSpanEnd: ({ span, data, end }) =>
            wrapApiPromiseResponse(
              data.result,
              response => {
                data.result = response;
                if (!wrapStreamResult(span, data)) {
                  end();
                }
              },
              end,
            ) || wrapStreamResult(span, data),
        },
      );
    }
  }

  return ((options: OpenAiOptions = {}) => {
    // oxlint-disable-next-line sdk/require-define-integration -- callers pass the returned function to `defineIntegration`
    return {
      name: provider.integrationName,
      setup(client) {
        invokeOrchestrionInstrumentation(client, provider.moduleNames, instrument, [options]);
      },
    };
  }) satisfies IntegrationFn;
}

/**
 * Build the span for an instrumented `create` call.
 * Returning `undefined` opts the payload out so no span is opened.
 */
function createGenAiSpan(
  data: OpenAiChannelContext,
  operation: string,
  provider: OpenAiCompatibleProvider,
  options: OpenAiOptions,
): Span | undefined {
  if (shouldSkipAiProviderSpan(provider.integrationName)) {
    return undefined;
  }

  const args = data.arguments ?? [];
  const params = args[0] as Record<string, unknown> | undefined;

  const call: OpenAiCallInfo = { operation, request: params };
  const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, call);
  data._sentryRecordOutputs = recordOutputs;

  // `extractRequestAttributes` defaults the provider to openai; override it for the concrete provider.
  const attributes = extractRequestAttributes(args, operation, recordInputs);
  attributes[GEN_AI_PROVIDER_NAME] = provider.providerName;
  attributes[SENTRY_ORIGIN] = provider.origin;
  const model = (params?.model as string) || 'unknown';
  const client = getClient();

  const span = startInactiveSpan({
    // With span streaming, omit the `'unknown'` model sentinel so the name stays low-cardinality.
    name: model !== 'unknown' || !(client && hasSpanStreamingEnabled(client)) ? `${operation} ${model}` : operation,
    op: getGenAiSpanOp(operation),
    attributes: attributes as Record<string, SpanAttributeValue>,
  });

  if (recordInputs && params) {
    addRequestAttributes(span, params, operation);
  }

  runGenAiSpanStart(options, span, call);
  data._sentryOnSpanEnd = result => runGenAiSpanEnd(options, span, call, result);

  return span;
}

type AsyncIterableStream = { [Symbol.asyncIterator]: () => AsyncIterator<unknown> };

function isAsyncIterable(value: unknown): value is AsyncIterableStream {
  return !!value && typeof (value as AsyncIterableStream)[Symbol.asyncIterator] === 'function';
}

/**
 * For a streaming `create({ stream: true })` the result is a `Stream` the caller consumes later. We can't
 * swap what `create` returns, but the `Stream` in `data.result` is the same instance the caller holds and
 * we observe it before the caller iterates — so we patch its async iterator in place to run through
 * `instrumentStream`, which accumulates the streamed attributes and ends the span when iteration finishes.
 * Only a streaming call resolves to an async-iterable, so that check alone distinguishes it. Returns `true`
 * to hand span-ending ownership to `instrumentStream`; `false` for non-streaming/errored results, which end
 * via the normal `beforeSpanEnd` path.
 */
function wrapStreamResult(span: Span, data: OpenAiChannelContext): boolean {
  const result = data.result;
  if (!isAsyncIterable(result)) {
    return false;
  }

  const iterate = result[Symbol.asyncIterator].bind(result);
  const instrumented = instrumentStream(
    { [Symbol.asyncIterator]: iterate },
    span,
    !!data._sentryRecordOutputs,
    getRequestSignal(data.arguments?.[1]),
    data._sentryOnSpanEnd,
  );
  result[Symbol.asyncIterator] = () => instrumented;

  return true;
}
