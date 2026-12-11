import type { Span } from '@sentry/core';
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
import type { GenAiSpanResult } from '../core/span-hooks';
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
import { getRequestAttributes, getUsageAttributes, toGenAiPart } from './utils';

/** The activities that we trace, by the gen_ai operation of their span. */
export type TanstackAIActivityOperation = 'embeddings' | 'decide';

/**
 * Starts the span of an `embed()` or `decide()` call. `call` is the options object of the call. The
 * span covers the whole call, and the channel makes it active, so the provider integrations skip the
 * request that the adapter sends. Returns the span and the function that ends it.
 */
export function startTanstackAIActivitySpan(
  options: TanstackAIOptions,
  operation: TanstackAIActivityOperation,
  call: TanstackAICallInfo,
): [Span, (result: GenAiSpanResult<unknown>) => void] {
  const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, call);
  const adapter = isObjectLike(call.adapter) ? call.adapter : {};

  const span = startInactiveSpan({
    name: `${operation} ${adapter.model}`,
    op: getGenAiSpanOp(operation),
    attributes: {
      [SENTRY_ORIGIN]: TANSTACK_AI_ORIGIN,
      [GEN_AI_OPERATION_NAME]: operation,
      [GEN_AI_PROVIDER_NAME]: adapter.name as string,
      [GEN_AI_REQUEST_MODEL]: adapter.model as string,
      ...getRequestAttributes(call.modelOptions as Record<string, unknown> | undefined),
      ...(recordInputs &&
        (operation === 'decide'
          ? { [GEN_AI_INPUT_MESSAGES]: getEvaluationInputMessages({ state: call.state, questions: call.questions }) }
          : { [GEN_AI_EMBEDDINGS_INPUT]: stringify([call.input].flat().map(toEmbeddingInput)) })),
    },
  });
  runGenAiSpanStart(options, span, call);

  return [
    span,
    result => {
      const { response } = result;
      if ('error' in result) {
        markCancelledIfAborted(span, call.abortSignal as AbortSignal | undefined);
      } else if (isObjectLike(response)) {
        // `decide()` returns the answers by question key, with its metadata under the reserved `meta` key.
        const { meta, ...answers } = response;
        const info = isObjectLike(meta) ? meta : response;
        span.setAttributes({
          [GEN_AI_RESPONSE_MODEL]: info.model as string,
          [GEN_AI_RESPONSE_ID]: info.id as string,
          ...(isObjectLike(info.usage) && getUsageAttributes(info.usage)),
          // The embedding vectors are not recorded, like in the provider integrations.
          ...(operation === 'decide' &&
            recordOutputs && {
              [GEN_AI_OUTPUT_MESSAGES]: getEvaluationOutputMessages(
                Object.fromEntries(Object.entries(answers).map(([key, answer]) => [key, toWireAnswer(answer)])),
              ),
            }),
        });
      }
      runGenAiSpanEnd(options, span, call, result);
    },
  ];
}

/**
 * `decide()` changes the answers of the model into its own shape (`boolean`, and `value` and `probability`
 * of the nearest option). The `gen_ai.output.messages` schema has the answers of the model, so we change
 * them back.
 */
function toWireAnswer(answer: unknown): unknown {
  if (!isObjectLike(answer)) {
    return answer;
  }
  const { type, value, probability, ...rest } = answer;
  return type === 'boolean'
    ? { type: 'noul', noul: probability }
    : { type, ...(type === 'choice' && { choice: value }), ...rest };
}

// An item is a string, a part, or an array of parts.
function toEmbeddingInput(item: unknown): unknown {
  return Array.isArray(item) ? item.map(toEmbeddingInput) : isObjectLike(item) ? toGenAiPart(item) : item;
}
