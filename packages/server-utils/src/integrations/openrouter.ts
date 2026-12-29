import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { IntegrationFn, Span } from '@sentry/core';
import { defineIntegration, startInactiveSpan } from '@sentry/core';
import { getGenAiSpanOp, markCancelledIfAborted, resolveGenAiCallRecording } from '../ai/core/utils';
import { getFetchOptionsRequestSignal } from '../ai/core/request-signal';
import { type GenAiSpanResult, runGenAiSpanEnd, runGenAiSpanStart } from '../ai/core/span-hooks';
import { OPENROUTER_INTEGRATION_NAME } from '../ai/openrouter/constants';
import { instrumentResponsesStream } from '../ai/openrouter/responses-streaming';
import { instrumentChatStream } from '../ai/openrouter/streaming';
import type { OpenRouterCallInfo, OpenRouterOptions } from '../ai/openrouter/types';
import { addResponseAttributes, extractRequestAttributes, getRequestBody, getSpanName } from '../ai/openrouter/utils';
import { shouldSkipAiProviderSpan } from '../ai/pi-ai/providers';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { CHANNELS } from '../orchestrion/channels';
import { openRouterModuleNames } from '../orchestrion/config/openrouter';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import { bindTracingChannelToSpan } from '../tracing-channel';

const INTEGRATION_NAME = OPENROUTER_INTEGRATION_NAME;

// The recording decision is made once, when the span starts, in the caller's async context.
type OpenRouterChannelContext = OrchestrionChannelContext & {
  _sentryRecordOutputs?: boolean;
  _sentryOnSpanEnd?: (result: GenAiSpanResult<unknown>) => void;
};

const _openRouterIntegration = ((options: OpenRouterOptions = {}) => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, openRouterModuleNames, instrumentOpenRouter, [options]);
    },
  };
}) satisfies IntegrationFn;

interface InstrumentedMethod {
  channel: string;
  operation: string;
  /** The keys the SDK nests the request body under, next to the request headers. */
  requestKeys: string[];
  instrumentStream?: typeof instrumentChatStream;
}

function instrumentOpenRouter(options: OpenRouterOptions): void {
  const methods: InstrumentedMethod[] = [
    {
      channel: CHANNELS.OPENROUTER_CHAT,
      operation: 'chat',
      requestKeys: ['chatRequest'],
      instrumentStream: instrumentChatStream,
    },
    {
      channel: CHANNELS.OPENROUTER_RESPONSES,
      operation: 'chat',
      requestKeys: ['responsesRequest'],
      instrumentStream: instrumentResponsesStream,
    },
    { channel: CHANNELS.OPENROUTER_EMBEDDINGS, operation: 'embeddings', requestKeys: ['requestBody'] },
    // `alpha.decisions` and `systemOne` take `decisionsRequest`, the top-level `decisions` takes `decisionsV1Request`.
    {
      channel: CHANNELS.OPENROUTER_DECISIONS,
      operation: 'decide',
      requestKeys: ['decisionsV1Request', 'decisionsRequest'],
    },
  ];

  for (const method of methods) {
    instrumentMethod(method, options);
  }
}

function instrumentMethod(
  { channel, operation, requestKeys, instrumentStream }: InstrumentedMethod,
  options: OpenRouterOptions,
): void {
  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<OpenRouterChannelContext>(channel),
    data => createSpan(data, operation, getRequestBody(data.arguments, requestKeys), options),
    {
      beforeSpanEnd: (span, data) => {
        if ('error' in data) {
          markCancelledIfAborted(span, getFetchOptionsRequestSignal(data.arguments?.[1]));
        }
        addResponseAttributes(span, data.result, !!data._sentryRecordOutputs);
        data._sentryOnSpanEnd?.('error' in data ? { error: data.error } : { response: data.result });
      },
      // A streamed response is read after `send` resolves, so the stream ends the span.
      deferSpanEnd: ({ span, data }) =>
        !!instrumentStream &&
        getRequestBody(data.arguments, requestKeys)?.stream === true &&
        instrumentStream(
          data.result,
          span,
          !!data._sentryRecordOutputs,
          getFetchOptionsRequestSignal(data.arguments?.[1]),
          result => data._sentryOnSpanEnd?.(result),
        ),
    },
  );
}

/** Returning `undefined` opts the call out, so no span is opened. */
function createSpan(
  data: OpenRouterChannelContext,
  operation: string,
  request: Record<string, unknown> | undefined,
  options: OpenRouterOptions,
): Span | undefined {
  if (shouldSkipAiProviderSpan(INTEGRATION_NAME)) {
    return undefined;
  }

  const call: OpenRouterCallInfo = { operation, request };
  const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, call);
  data._sentryRecordOutputs = recordOutputs;

  const attributes = extractRequestAttributes(request, operation, recordInputs);
  const span = startInactiveSpan({
    name: getSpanName(operation, attributes),
    op: getGenAiSpanOp(operation),
    attributes,
  });

  runGenAiSpanStart(options, span, call);
  data._sentryOnSpanEnd = result => runGenAiSpanEnd(options, span, call, result);

  return span;
}

/**
 * Adds tracing for chat completions, Responses API calls, embeddings and decisions made with the OpenRouter SDK
 * (`@openrouter/sdk` >=0.11.2 <2). Requires the Sentry runtime hook (`--import`) or a Sentry bundler plugin.
 */
export const openRouterIntegration = /* @__PURE__ */ defineIntegration(_openRouterIntegration);
