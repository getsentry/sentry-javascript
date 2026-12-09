import type { Span, SpanAttributes } from '@sentry/core';
import { isObjectLike, startInactiveSpan, stringify } from '@sentry/core';
import {
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { runGenAiSpanEnd, runGenAiSpanStart } from '../core/span-hooks';
import {
  getEvaluationInputMessages,
  getEvaluationOutputMessages,
  getGenAiSpanOp,
  markCancelledIfAborted,
  resolveGenAiCallRecording,
} from '../core/utils';
import { TANSTACK_AI_ORIGIN } from './constants';
import type { TanstackAIOptions } from './index';
import type { TanstackAICallInfo } from './types';
import { getRequestAttributes, getUsageAttributes } from './utils';

/** The activities that we trace, by the gen_ai operation of their span. */
export type TanstackAIActivityOperation = 'embeddings' | 'decide';

/** What the span needs when the activity ends. */
export interface TanstackAIActivitySpan {
  span: Span;
  end(result: { response?: unknown; error?: unknown }): void;
}

/**
 * Starts the span of an `embed()` or `decide()` call. `call` is the options object of the call. The
 * span covers the whole call, and the channel makes it active, so the provider integrations skip the
 * request that the adapter sends.
 */
export function startTanstackAIActivitySpan(
  options: TanstackAIOptions,
  operation: TanstackAIActivityOperation,
  call: TanstackAICallInfo,
): TanstackAIActivitySpan {
  const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, call);
  const adapter = isObjectLike(call.adapter) ? call.adapter : {};
  const model = typeof adapter.model === 'string' ? adapter.model : undefined;

  const span = startInactiveSpan({
    name: model ? `${operation} ${model}` : operation,
    op: getGenAiSpanOp(operation),
    attributes: {
      [SENTRY_ORIGIN]: TANSTACK_AI_ORIGIN,
      [GEN_AI_OPERATION_NAME]: operation,
      [GEN_AI_PROVIDER_NAME]: typeof adapter.name === 'string' ? adapter.name : undefined,
      [GEN_AI_REQUEST_MODEL]: model,
      ...getRequestAttributes(call.modelOptions as Record<string, unknown> | undefined),
      ...(recordInputs ? getInputAttributes(operation, call) : {}),
    },
  });
  runGenAiSpanStart(options, span, call);

  return {
    span,
    end({ response, error }) {
      if (error !== undefined) {
        markCancelledIfAborted(span, call.abortSignal as AbortSignal | undefined);
        runGenAiSpanEnd(options, span, call, { error });
        return;
      }
      if (isObjectLike(response)) {
        span.setAttributes(getResponseAttributes(operation, response, recordOutputs));
      }
      runGenAiSpanEnd(options, span, call, { response });
    },
  };
}

function getInputAttributes(operation: TanstackAIActivityOperation, call: TanstackAICallInfo): SpanAttributes {
  if (operation === 'decide') {
    return { [GEN_AI_INPUT_MESSAGES]: getEvaluationInputMessages({ state: call.state, questions: call.questions }) };
  }
  const input = Array.isArray(call.input) ? call.input : [call.input];
  return { [GEN_AI_EMBEDDINGS_INPUT]: stringify(input.map(toEmbeddingInput)) };
}

/**
 * A text part becomes its text, so a text-only input looks like the input of the provider SDKs. An
 * image keeps only its URL, because inline images are base64 data.
 */
function toEmbeddingInput(item: unknown): unknown {
  if (Array.isArray(item)) {
    return item.map(toEmbeddingInput);
  }
  if (!isObjectLike(item)) {
    return item;
  }
  if (item.type === 'text') {
    return item.content;
  }
  const source = isObjectLike(item.source) ? item.source : {};
  return source.type === 'url'
    ? { type: 'uri', modality: item.type, uri: source.value }
    : { type: 'blob', modality: item.type };
}

function getResponseAttributes(
  operation: TanstackAIActivityOperation,
  response: Record<string, unknown>,
  recordOutputs: boolean,
): SpanAttributes {
  // `decide()` returns the answers by question key, with its metadata under the reserved `meta` key.
  const { meta, ...answers } = response;
  const info = operation === 'decide' && isObjectLike(meta) ? meta : response;
  return {
    [GEN_AI_RESPONSE_MODEL]: typeof info.model === 'string' ? info.model : undefined,
    [GEN_AI_RESPONSE_ID]: typeof info.id === 'string' ? info.id : undefined,
    ...(isObjectLike(info.usage) ? getUsageAttributes(info.usage) : {}),
    // The embedding vectors are not recorded, like in the provider integrations.
    ...(operation === 'decide' && recordOutputs
      ? { [GEN_AI_OUTPUT_MESSAGES]: getEvaluationOutputMessages(answers) }
      : {}),
  };
}
