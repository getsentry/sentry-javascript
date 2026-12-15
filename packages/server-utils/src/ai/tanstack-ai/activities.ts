import type { Span } from '@sentry/core';
import { isObjectLike, startInactiveSpan, stringify, withActiveSpan } from '@sentry/core';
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
import { getEvaluationInputMessages, getEvaluationOutputMessages } from '../core/decide';
import { recordTimeToFirstChunk } from '../core/time-to-first-chunk';
import { getGenAiSpanOp, mapObjectValues, markCancelledIfAborted, resolveGenAiCallRecording } from '../core/utils';
import { OUTPUT_CHUNK_TYPES, TANSTACK_AI_ORIGIN } from './constants';
import type { TanstackAIOptions } from './index';
import type { TanstackAICallInfo } from './types';
import { getRequestAttributes, getUsageAttributes, toGenAiPart } from './utils';
import { bindAsyncIterable } from './wrap';

/** The activities that we trace. The media activities and `summarize()` are `generate_content` spans. */
export type TanstackAIActivity = 'embed' | 'decide' | 'summarize' | 'image' | 'speech' | 'transcription' | 'audio';

/**
 * Starts the span of an activity call, such as `embed()`, `decide()` or `generateImage()`. `call` is the
 * options object of the call. The span covers the whole call, and the channel makes it active, so the
 * provider integrations skip the request that the adapter sends. Returns the span and the function that
 * ends it.
 */
export function startTanstackAIActivitySpan(
  options: TanstackAIOptions,
  activity: TanstackAIActivity,
  call: TanstackAICallInfo,
): [Span, (result: GenAiSpanResult<unknown>) => void] {
  const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, call);
  const adapter = isObjectLike(call.adapter) ? call.adapter : {};
  const operation = activity === 'embed' ? 'embeddings' : activity === 'decide' ? 'decide' : 'generate_content';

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
        (activity === 'embed'
          ? { [GEN_AI_EMBEDDINGS_INPUT]: stringify([call.input].flat().map(toEmbeddingInput)) }
          : {
              [GEN_AI_INPUT_MESSAGES]:
                activity === 'decide'
                  ? getEvaluationInputMessages({ state: call.state, questions: call.questions })
                  : stringify([{ role: 'user', parts: getInputParts(activity, call) }]),
            })),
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
          ...(recordOutputs &&
            activity !== 'embed' && {
              [GEN_AI_OUTPUT_MESSAGES]:
                activity === 'decide'
                  ? getEvaluationOutputMessages(mapObjectValues(answers, toWireAnswer))
                  : stringify([{ role: 'assistant', parts: getOutputParts(activity, response) }]),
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
function toWireAnswer(answer: Record<string, unknown>): unknown {
  const { type, value, probability, ...rest } = answer;
  return type === 'boolean'
    ? { type: 'noul', noul: probability }
    : { type, ...(type === 'choice' && { choice: value }), ...rest };
}

// An item is a string, a part, or an array of parts.
function toEmbeddingInput(item: unknown): unknown {
  return Array.isArray(item) ? item.map(toEmbeddingInput) : isObjectLike(item) ? toGenAiPart(item) : item;
}

// The prompt of the call: the text of `summarize()` and `generateSpeech()`, the audio of
// `generateTranscription()`, and the text or parts of the other activities.
function getInputParts(activity: TanstackAIActivity, call: TanstackAICallInfo): unknown[] {
  if (activity === 'transcription') {
    const audio = call.audio;
    const isUrl = typeof audio === 'string' && /^(https?|data):/.test(audio);
    // A `File` or `Blob` has its MIME type in `type`.
    const mimeType = isObjectLike(audio) && typeof audio.type === 'string' && audio.type ? audio.type : undefined;
    return [
      toGenAiPart({ type: 'audio', source: isUrl ? { type: 'url', value: audio } : { type: 'data', mimeType } }),
      ...(typeof call.prompt === 'string' ? [{ type: 'text', content: call.prompt }] : []),
    ];
  }
  // `generateSpeech()` takes `turns` of a dialogue in place of `text`.
  const prompt =
    activity === 'speech' && Array.isArray(call.turns)
      ? call.turns.map(turn => (isObjectLike(turn) ? turn.text : turn)).join('\n')
      : activity === 'summarize' || activity === 'speech'
        ? call.text
        : call.prompt;
  return Array.isArray(prompt) ? prompt.filter(isObjectLike).map(toGenAiPart) : [{ type: 'text', content: prompt }];
}

// The generated content: text for `summarize()` and `generateTranscription()`, and media parts for the others.
function getOutputParts(activity: TanstackAIActivity, response: Record<string, unknown>): unknown[] {
  switch (activity) {
    case 'summarize':
      return [{ type: 'text', content: response.summary }];
    case 'transcription':
      return [{ type: 'text', content: response.text }];
    case 'image':
      return Array.isArray(response.images) ? response.images.map(image => toMediaPart('image', image)) : [];
    case 'speech':
      // The audio of speech is always base64.
      return [toMediaPart('audio', { contentType: response.contentType })];
    default:
      return [toMediaPart('audio', response.audio)];
  }
}

// A generated image or audio has a `url` or `b64Json`, and sometimes a `contentType`.
function toMediaPart(modality: string, media: unknown): Record<string, unknown> {
  const { url, contentType } = isObjectLike(media) ? media : {};
  return toGenAiPart({
    type: modality,
    source:
      typeof url === 'string'
        ? { type: 'url', value: url, mimeType: contentType }
        : { type: 'data', mimeType: contentType },
  });
}

/** Whether a `summarize()` call reads `summarizeStream` of its adapter, in place of calling `runSummarize`. */
export function isNativeSummarizeStream(call: TanstackAICallInfo): boolean {
  return !!call.stream && isObjectLike(call.adapter) && typeof call.adapter.summarizeStream === 'function';
}

/**
 * Returns a copy of a `summarize({ stream: true })` call whose adapter makes `span` active while
 * `summarizeStream` runs, so the provider integrations skip its request. `onResult` gets the result chunk
 * of the stream. `end` runs when the stream fails or ends.
 */
export function wrapSummarizeStreamCall(
  call: TanstackAICallInfo,
  span: Span,
  onResult: (result: unknown) => void,
  end: (error?: unknown) => void,
): TanstackAICallInfo {
  const adapter = new Proxy(call.adapter as object, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop);
      if (typeof value !== 'function') {
        return value;
      }
      if (prop !== 'summarizeStream') {
        // Adapters are class instances, and their methods can use private fields.
        return value.bind(target);
      }
      return (...args: unknown[]) => {
        let stream: AsyncIterable<unknown>;
        try {
          stream = withActiveSpan(span, () => value.apply(target, args));
        } catch (error) {
          end(error);
          throw error;
        }
        return readSummarizeStream(stream, span, onResult, end);
      };
    },
  });
  return { ...call, adapter };
}

async function* readSummarizeStream(
  stream: AsyncIterable<unknown>,
  span: Span,
  onResult: (result: unknown) => void,
  end: (error?: unknown) => void,
): AsyncGenerator<unknown> {
  // A failed request comes as a `RUN_ERROR` chunk, not as a thrown error.
  let failure: Error | undefined;
  try {
    for await (const chunk of bindAsyncIterable(stream, span)) {
      if (!isObjectLike(chunk)) {
        yield chunk;
        continue;
      }
      if (OUTPUT_CHUNK_TYPES.has(chunk.type)) {
        recordTimeToFirstChunk(span);
      } else if (chunk.type === 'CUSTOM' && chunk.name === 'generation:result') {
        onResult(chunk.value);
      } else if (chunk.type === 'RUN_ERROR') {
        failure = new Error(typeof chunk.message === 'string' ? chunk.message : 'Summarization failed');
      }
      yield chunk;
    }
  } catch (error) {
    end(error);
    throw error;
  } finally {
    // Also when the caller stops reading the stream early.
    end(failure);
  }
}
