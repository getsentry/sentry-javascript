import type { Span } from '@sentry/core';
import { debug } from '@sentry/core';
import {
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_STOP_SEQUENCES as ATTR_GEN_AI_REQUEST_STOP_SEQUENCES,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_REQUEST_TOP_P,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_GENERATE_CONTENT } from '@sentry/conventions/op';
import type { GenAiSpanHooks, GenAiSpanResult } from '../../../ai/core/span-hooks';
import { runGenAiSpanEnd, runGenAiSpanStart } from '../../../ai/core/span-hooks';
import type { GenAiCallOptions, StreamResponseState } from '../../../ai/core/utils';
import type { GenAiMessagePart } from '../../../ai/types';
import {
  endStreamSpan,
  getErrorStatus,
  getTokenUsageAttributes,
  resolveGenAiCallRecording,
} from '../../../ai/core/utils';
import { isInsidePiAiSpan } from '../../../ai/pi-ai/providers';
import { DEBUG_BUILD } from '../../../debug-build';
import {
  GEN_AI_OPERATION_NAME_VALUE_CHAT,
  GEN_AI_OPERATION_NAME_VALUE_GENERATE_CONTENT,
  GEN_AI_SYSTEM_VALUE_AWS_BEDROCK,
} from '../constants';
import type { CommandInput, NormalizedRequest, NormalizedResponse } from '../types';
import {
  appendStreamPart,
  contentBlocksToParts,
  getClaudeInputAttributes,
  getConverseInputAttributes,
  getPromptInputAttributes,
  setOutputMessages,
  startStreamToolCall,
} from './bedrock-runtime-content';
import type { RequestMetadata, ServiceExtension } from './ServiceExtension';

// Simplified types inlined from @aws-sdk/client-bedrock-runtime
// Only the fields accessed by this instrumentation are included
interface TokenUsage {
  inputTokens: number | undefined;
  outputTokens: number | undefined;
  totalTokens: number | undefined;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
}

interface ConverseStreamOutput {
  messageStop?: { stopReason?: string };
  metadata?: { usage?: TokenUsage };
  [key: string]: unknown;
}

// Streamed `InvokeModel` chunks and response bodies are model-family-specific JSON (titan, nova,
// claude, llama, cohere, mistral); the record helpers probe the shapes defensively, so `any` instead
// of one structural type per family.
type ParsedChunk = any;

/** The output parts are only collected when outputs are recorded. */
type BedrockStreamState = StreamResponseState & { parts?: GenAiMessagePart[] };

const textDecoder = /* @__PURE__ */ new TextDecoder();

/**
 * The call that `recordInputs`/`recordOutputs` decide on, and that the span hooks get: a Bedrock Runtime
 * command as sent.
 */
export interface BedrockRuntimeCallInfo {
  /** The command name, such as `Converse` or `InvokeModelWithResponseStream`. */
  commandName: string;
  /** The command input as passed. */
  input: CommandInput;
}

/**
 * Options for the Bedrock Runtime instrumentation of the AWS integration. `onSpanEnd` gets the command
 * output; for `ConverseStream` and `InvokeModelWithResponseStream` it is `undefined`.
 */
export type BedrockRuntimeOptions = GenAiCallOptions<BedrockRuntimeCallInfo> & GenAiSpanHooks<BedrockRuntimeCallInfo>;

interface BedrockRuntimeCall {
  info: BedrockRuntimeCallInfo;
  recordOutputs: boolean;
}

export class BedrockRuntimeServiceExtension implements ServiceExtension {
  // Requests pi-ai sends, which its own `gen_ai.chat` span already reports. They keep the plain AWS
  // client span, without the model call on it.
  private _piAiRequests: WeakSet<NormalizedRequest> = new WeakSet();

  // Decided when the request starts, in the caller's async context, and reused by the response hooks.
  private _calls: WeakMap<NormalizedRequest, BedrockRuntimeCall> = new WeakMap();

  public constructor(private readonly _options: BedrockRuntimeOptions = {}) {}

  private _resolveRecording(request: NormalizedRequest): boolean {
    const info: BedrockRuntimeCallInfo = { commandName: request.commandName, input: request.commandInput };
    const { recordInputs, recordOutputs } = resolveGenAiCallRecording(this._options, info);
    this._calls.set(request, { info, recordOutputs });
    return recordInputs;
  }

  private _shouldRecordOutputs(response: NormalizedResponse): boolean {
    return this._calls.get(response.request)?.recordOutputs ?? false;
  }

  private _runSpanEnd(request: NormalizedRequest, span: Span, result: GenAiSpanResult<unknown>): void {
    const call = this._calls.get(request);
    if (call) {
      runGenAiSpanEnd(this._options, span, call.info, result);
    }
  }

  public requestPostSpanHook(request: NormalizedRequest, span: Span): void {
    const call = this._calls.get(request);
    if (call) {
      runGenAiSpanStart(this._options, span, call.info);
    }
  }

  public errorHook(request: NormalizedRequest, error: unknown, span: Span): void {
    this._runSpanEnd(request, span, { error });
  }

  public requestPreSpanHook(request: NormalizedRequest): RequestMetadata {
    if (isInsidePiAiSpan()) {
      this._piAiRequests.add(request);
      return {};
    }

    switch (request.commandName) {
      case 'Converse':
        return this._requestPreSpanHookConverse(request, false);
      case 'ConverseStream':
        return this._requestPreSpanHookConverse(request, true);
      case 'InvokeModel':
        return this._requestPreSpanHookInvokeModel(request, false);
      case 'InvokeModelWithResponseStream':
        return this._requestPreSpanHookInvokeModel(request, true);
    }

    return {};
  }

  public responseHook(response: NormalizedResponse, span: Span): void {
    if (this._piAiRequests.has(response.request)) {
      return;
    }

    const commandName = response.request.commandName;

    if (!span.isRecording()) {
      // Streaming spans are ended by the wrapped stream (the subscriber's `deferSpanEnd` suppresses
      // the helper's own `end()`). When the span isn't recording we skip wrapping, so end it here to
      // avoid leaking an open span. Non-streaming commands are ended by the helper, so leave them.
      if (commandName === 'ConverseStream' || commandName === 'InvokeModelWithResponseStream') {
        span.end();
      }
      return;
    }

    switch (commandName) {
      case 'Converse':
        return this._responseHookConverse(response, span);
      case 'ConverseStream':
        return this._responseHookConverseStream(response, span);
      case 'InvokeModel':
        return this._responseHookInvokeModel(response, span);
      case 'InvokeModelWithResponseStream':
        return this._responseHookInvokeModelWithResponseStream(response, span);
    }
  }

  private _requestPreSpanHookConverse(request: NormalizedRequest, isStream: boolean): RequestMetadata {
    let spanName = GEN_AI_OPERATION_NAME_VALUE_CHAT;
    const spanAttributes: Record<string, unknown> = {
      [GEN_AI_PROVIDER_NAME]: GEN_AI_SYSTEM_VALUE_AWS_BEDROCK,
      [GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_NAME_VALUE_CHAT,
    };

    const recordInputs = this._resolveRecording(request);

    const modelId = request.commandInput.modelId;
    if (modelId) {
      spanAttributes[GEN_AI_REQUEST_MODEL] = modelId;
      if (spanName) {
        spanName += ` ${modelId}`;
      }
    }

    const inferenceConfig = request.commandInput.inferenceConfig;
    if (inferenceConfig) {
      const { maxTokens, temperature, topP, stopSequences } = inferenceConfig;
      if (maxTokens !== undefined) {
        spanAttributes[GEN_AI_REQUEST_MAX_TOKENS] = maxTokens;
      }
      if (temperature !== undefined) {
        spanAttributes[GEN_AI_REQUEST_TEMPERATURE] = temperature;
      }
      if (topP !== undefined) {
        spanAttributes[GEN_AI_REQUEST_TOP_P] = topP;
      }
      if (stopSequences !== undefined) {
        spanAttributes[ATTR_GEN_AI_REQUEST_STOP_SEQUENCES] = stopSequences;
      }
    }

    if (recordInputs) {
      Object.assign(spanAttributes, getConverseInputAttributes(request.commandInput));
    }

    return {
      spanName,
      spanOp: GEN_AI_CHAT,
      isStream,
      spanAttributes,
    };
  }

  private _requestPreSpanHookInvokeModel(request: NormalizedRequest, isStream: boolean): RequestMetadata {
    let spanName = GEN_AI_OPERATION_NAME_VALUE_GENERATE_CONTENT;
    const spanAttributes: Record<string, unknown> = {
      [GEN_AI_PROVIDER_NAME]: GEN_AI_SYSTEM_VALUE_AWS_BEDROCK,
      [GEN_AI_OPERATION_NAME]: GEN_AI_OPERATION_NAME_VALUE_GENERATE_CONTENT,
    };

    const recordInputs = this._resolveRecording(request);
    const modelId = request.commandInput?.modelId;
    if (modelId) {
      spanAttributes[GEN_AI_REQUEST_MODEL] = modelId;
      spanName += ` ${modelId}`;
    }

    const requestBody = parseRequestBody(request.commandInput?.body);
    if (requestBody && typeof modelId === 'string') {
      if (modelId.includes('amazon.titan')) {
        if (requestBody.textGenerationConfig?.temperature !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TEMPERATURE] = requestBody.textGenerationConfig.temperature;
        }
        if (requestBody.textGenerationConfig?.topP !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TOP_P] = requestBody.textGenerationConfig.topP;
        }
        if (requestBody.textGenerationConfig?.maxTokenCount !== undefined) {
          spanAttributes[GEN_AI_REQUEST_MAX_TOKENS] = requestBody.textGenerationConfig.maxTokenCount;
        }
        if (requestBody.textGenerationConfig?.stopSequences !== undefined) {
          spanAttributes[ATTR_GEN_AI_REQUEST_STOP_SEQUENCES] = requestBody.textGenerationConfig.stopSequences;
        }
      } else if (modelId.includes('amazon.nova')) {
        if (requestBody.inferenceConfig?.temperature !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TEMPERATURE] = requestBody.inferenceConfig.temperature;
        }
        if (requestBody.inferenceConfig?.top_p !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TOP_P] = requestBody.inferenceConfig.top_p;
        }
        if (requestBody.inferenceConfig?.max_new_tokens !== undefined) {
          spanAttributes[GEN_AI_REQUEST_MAX_TOKENS] = requestBody.inferenceConfig.max_new_tokens;
        }
        if (requestBody.inferenceConfig?.stopSequences !== undefined) {
          spanAttributes[ATTR_GEN_AI_REQUEST_STOP_SEQUENCES] = requestBody.inferenceConfig.stopSequences;
        }
      } else if (modelId.includes('anthropic.claude')) {
        if (requestBody.max_tokens !== undefined) {
          spanAttributes[GEN_AI_REQUEST_MAX_TOKENS] = requestBody.max_tokens;
        }
        if (requestBody.temperature !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TEMPERATURE] = requestBody.temperature;
        }
        if (requestBody.top_p !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TOP_P] = requestBody.top_p;
        }
        if (requestBody.stop_sequences !== undefined) {
          spanAttributes[ATTR_GEN_AI_REQUEST_STOP_SEQUENCES] = requestBody.stop_sequences;
        }
      } else if (modelId.includes('meta.llama')) {
        if (requestBody.max_gen_len !== undefined) {
          spanAttributes[GEN_AI_REQUEST_MAX_TOKENS] = requestBody.max_gen_len;
        }
        if (requestBody.temperature !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TEMPERATURE] = requestBody.temperature;
        }
        if (requestBody.top_p !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TOP_P] = requestBody.top_p;
        }
        // request for meta llama models does not contain stop_sequences field
      } else if (modelId.includes('cohere.command-r')) {
        if (requestBody.max_tokens !== undefined) {
          spanAttributes[GEN_AI_REQUEST_MAX_TOKENS] = requestBody.max_tokens;
        }
        if (requestBody.temperature !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TEMPERATURE] = requestBody.temperature;
        }
        if (requestBody.p !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TOP_P] = requestBody.p;
        }
        if (requestBody.message !== undefined) {
          // NOTE: We approximate the token count since this value is not directly available in the body.
          // According to Bedrock docs they use (total_chars / 6) to approximate token count for pricing.
          spanAttributes[GEN_AI_USAGE_INPUT_TOKENS] = Math.ceil(requestBody.message.length / 6);
        }
        if (requestBody.stop_sequences !== undefined) {
          spanAttributes[ATTR_GEN_AI_REQUEST_STOP_SEQUENCES] = requestBody.stop_sequences;
        }
      } else if (modelId.includes('cohere.command')) {
        if (requestBody.max_tokens !== undefined) {
          spanAttributes[GEN_AI_REQUEST_MAX_TOKENS] = requestBody.max_tokens;
        }
        if (requestBody.temperature !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TEMPERATURE] = requestBody.temperature;
        }
        if (requestBody.p !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TOP_P] = requestBody.p;
        }
        if (requestBody.prompt !== undefined) {
          spanAttributes[GEN_AI_USAGE_INPUT_TOKENS] = Math.ceil(requestBody.prompt.length / 6);
        }
        if (requestBody.stop_sequences !== undefined) {
          spanAttributes[ATTR_GEN_AI_REQUEST_STOP_SEQUENCES] = requestBody.stop_sequences;
        }
      } else if (modelId.includes('mistral')) {
        if (requestBody.prompt !== undefined) {
          spanAttributes[GEN_AI_USAGE_INPUT_TOKENS] = Math.ceil(requestBody.prompt.length / 6);
        }
        if (requestBody.max_tokens !== undefined) {
          spanAttributes[GEN_AI_REQUEST_MAX_TOKENS] = requestBody.max_tokens;
        }
        if (requestBody.temperature !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TEMPERATURE] = requestBody.temperature;
        }
        if (requestBody.top_p !== undefined) {
          spanAttributes[GEN_AI_REQUEST_TOP_P] = requestBody.top_p;
        }
        if (requestBody.stop !== undefined) {
          spanAttributes[ATTR_GEN_AI_REQUEST_STOP_SEQUENCES] = requestBody.stop;
        }
      }

      if (recordInputs) {
        Object.assign(spanAttributes, getInvokeModelInputAttributes(modelId, requestBody));
      }
    }

    return {
      spanName,
      spanOp: GEN_AI_GENERATE_CONTENT,
      isStream,
      spanAttributes,
    };
  }

  private _responseHookConverse(response: NormalizedResponse, span: Span): void {
    const { stopReason, usage, output } = response.data;

    setStopReason(span, stopReason);
    if (this._shouldRecordOutputs(response)) {
      setOutputMessages(span, contentBlocksToParts(output?.message?.content));
    }
    span.setAttributes(
      getTokenUsageAttributes(
        // With prompt caching, `inputTokens` leaves out cache reads and writes, which the conventions count as input.
        typeof usage?.inputTokens === 'number'
          ? usage.inputTokens + (usage.cacheReadInputTokens ?? 0) + (usage.cacheWriteInputTokens ?? 0)
          : undefined,
        usage?.outputTokens,
        usage?.cacheWriteInputTokens,
        usage?.cacheReadInputTokens,
      ),
    );
    this._runSpanEnd(response.request, span, { response: response.data });
  }

  private _responseHookConverseStream(response: NormalizedResponse, span: Span): void {
    if (!response.data?.stream) {
      this._runSpanEnd(response.request, span, { response: response.data });
      span.end();
      return;
    }

    // Wrap and replace the response stream in place to process events into telemetry
    // before yielding to the user.
    response.data.stream = instrumentStream(
      response.data.stream as AsyncIterable<ConverseStreamOutput>,
      span,
      response.request.abortSignal,
      this._shouldRecordOutputs(response),
      processConverseStreamEvent,
      result => this._runSpanEnd(response.request, span, result),
    );
  }

  private _responseHookInvokeModel(response: NormalizedResponse, span: Span): void {
    const currentModelId = response.request.commandInput?.modelId;
    if (response.data?.body) {
      const decodedResponseBody = textDecoder.decode(response.data.body);
      const responseBody = JSON.parse(decodedResponseBody);
      // Nova; Claude and Llama; Cohere Command R; Titan; Cohere Command; Mistral.
      const finishReason =
        responseBody.stopReason ??
        responseBody.stop_reason ??
        responseBody.finish_reason ??
        responseBody.results?.[0]?.completionReason ??
        responseBody.generations?.[0]?.finish_reason ??
        responseBody.outputs?.[0]?.stop_reason;
      setStopReason(span, finishReason);
      if (currentModelId.includes('amazon.titan')) {
        if (responseBody.inputTextTokenCount !== undefined) {
          span.setAttribute(GEN_AI_USAGE_INPUT_TOKENS, responseBody.inputTextTokenCount);
        }
        if (responseBody.results?.[0]?.tokenCount !== undefined) {
          span.setAttribute(GEN_AI_USAGE_OUTPUT_TOKENS, responseBody.results[0].tokenCount);
        }
      } else if (currentModelId.includes('amazon.nova')) {
        if (responseBody.usage !== undefined) {
          if (responseBody.usage.inputTokens !== undefined) {
            span.setAttribute(GEN_AI_USAGE_INPUT_TOKENS, responseBody.usage.inputTokens);
          }
          if (responseBody.usage.outputTokens !== undefined) {
            span.setAttribute(GEN_AI_USAGE_OUTPUT_TOKENS, responseBody.usage.outputTokens);
          }
        }
      } else if (currentModelId.includes('anthropic.claude')) {
        const usage = responseBody.usage;
        span.setAttributes(
          getTokenUsageAttributes(
            // Anthropic's `input_tokens` leaves out cache reads and writes, which the conventions count as input.
            typeof usage?.input_tokens === 'number'
              ? usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
              : undefined,
            usage?.output_tokens,
            usage?.cache_creation_input_tokens,
            usage?.cache_read_input_tokens,
          ),
        );
      } else if (currentModelId.includes('meta.llama')) {
        if (responseBody.prompt_token_count !== undefined) {
          span.setAttribute(GEN_AI_USAGE_INPUT_TOKENS, responseBody.prompt_token_count);
        }
        if (responseBody.generation_token_count !== undefined) {
          span.setAttribute(GEN_AI_USAGE_OUTPUT_TOKENS, responseBody.generation_token_count);
        }
      } else if (currentModelId.includes('cohere.command-r')) {
        if (responseBody.text !== undefined) {
          span.setAttribute(GEN_AI_USAGE_OUTPUT_TOKENS, Math.ceil(responseBody.text.length / 6));
        }
      } else if (currentModelId.includes('cohere.command')) {
        if (responseBody.generations?.[0]?.text !== undefined) {
          span.setAttribute(GEN_AI_USAGE_OUTPUT_TOKENS, Math.ceil(responseBody.generations[0].text.length / 6));
        }
      } else if (currentModelId.includes('mistral')) {
        if (responseBody.outputs?.[0]?.text !== undefined) {
          span.setAttribute(GEN_AI_USAGE_OUTPUT_TOKENS, Math.ceil(responseBody.outputs[0].text.length / 6));
        }
      }
      if (this._shouldRecordOutputs(response)) {
        setOutputMessages(span, getInvokeModelOutputParts(responseBody));
      }
    }
    this._runSpanEnd(response.request, span, { response: response.data });
  }

  private _responseHookInvokeModelWithResponseStream(response: NormalizedResponse, span: Span): void {
    const stream = response.data?.body;
    const modelId = response.request.commandInput?.modelId;
    if (!stream) {
      this._runSpanEnd(response.request, span, { response: response.data });
      span.end();
      return;
    }

    // Resolved once: the model family is fixed for the whole stream, and for unrecognized families
    // the chunks don't need to be parsed at all.
    const processChunk = typeof modelId === 'string' ? resolveStreamProcessor(modelId) : undefined;

    // Replace the original response body with our instrumented stream, deferring span.end() until the
    // entire stream is consumed. Downstream consumers still receive the full stream.
    response.data.body = instrumentStream(
      stream as AsyncIterable<{ chunk?: { bytes?: Uint8Array } }>,
      span,
      response.request.abortSignal,
      this._shouldRecordOutputs(response),
      (item, state) => {
        if (processChunk) {
          const parsedChunk = parseChunk(item?.chunk?.bytes);
          if (parsedChunk) {
            appendStreamPart(state.parts, 0, 'text', getResponseText(parsedChunk));
            processChunk(parsedChunk, state);
          }
        }
      },
      result => this._runSpanEnd(response.request, span, result),
    );
  }
}

function getInvokeModelOutputParts(responseBody: ParsedChunk): GenAiMessagePart[] {
  // Nova and Claude return content blocks, the other families one text.
  return contentBlocksToParts(
    responseBody.output?.message?.content ?? responseBody.content ?? [{ text: getResponseText(responseBody) }],
  );
}

/** The text of a Titan, Llama, Cohere Command R, Cohere Command, or Mistral response body or stream chunk. */
function getResponseText(body: ParsedChunk): unknown {
  return (
    body.outputText ??
    body.results?.[0]?.outputText ??
    body.generation ??
    body.text ??
    body.generations?.[0]?.text ??
    body.outputs?.[0]?.text
  );
}

function getInvokeModelInputAttributes(modelId: string, requestBody: ParsedChunk): Record<string, unknown> {
  if (modelId.includes('amazon.nova')) return getConverseInputAttributes(requestBody);
  if (modelId.includes('anthropic.claude')) return getClaudeInputAttributes(requestBody);
  // The other families send one prompt string: Titan as `inputText`, Cohere Command R as `message`.
  return getPromptInputAttributes(requestBody.inputText ?? requestBody.message ?? requestBody.prompt);
}

type StreamProcessor = (parsedChunk: ParsedChunk, state: BedrockStreamState) => void;

function resolveStreamProcessor(modelId: string): StreamProcessor | undefined {
  if (modelId.includes('amazon.titan')) return processTitanChunk;
  if (modelId.includes('anthropic.claude')) return processClaudeChunk;
  if (modelId.includes('amazon.nova')) return processNovaChunk;
  if (modelId.includes('meta.llama')) return processLlamaChunk;
  if (modelId.includes('cohere.command-r')) return processCohereRChunk;
  if (modelId.includes('cohere.command')) return processCohereChunk;
  if (modelId.includes('mistral')) return processMistralChunk;
  return undefined;
}

/** Collects the stream items into a state and sets the span attributes from it when the stream ends. */
async function* instrumentStream<T>(
  stream: AsyncIterable<T>,
  span: Span,
  abortSignal: AbortSignal | undefined,
  recordOutputs: boolean,
  processItem: (item: T, state: BedrockStreamState) => void,
  beforeSpanEnd: (result: GenAiSpanResult<never>) => void,
): AsyncGenerator<T> {
  const state: BedrockStreamState = {
    finishReasons: [],
    responseTexts: [],
    toolCalls: [],
    parts: recordOutputs ? [] : undefined,
  };
  const result: GenAiSpanResult<never> = {};
  try {
    for await (const item of stream) {
      processItem(item, state);
      yield item;
    }
  } catch (error) {
    span.setStatus(getErrorStatus(abortSignal));
    result.error = error;
    throw error;
  } finally {
    if (state.parts) {
      setOutputMessages(span, state.parts);
    }
    endStreamSpan(span, state, false, () => beforeSpanEnd(result));
  }
}

function processConverseStreamEvent(event: ConverseStreamOutput, state: BedrockStreamState): void {
  appendConverseStreamContent(event, state);
  pushFinishReason(state, event.messageStop?.stopReason);
  const usage = event.metadata?.usage;
  if (usage) {
    // With prompt caching, `inputTokens` leaves out cache reads and writes, which the conventions count as input.
    state.promptTokens =
      typeof usage.inputTokens === 'number'
        ? usage.inputTokens + (usage.cacheReadInputTokens ?? 0) + (usage.cacheWriteInputTokens ?? 0)
        : undefined;
    state.completionTokens = usage.outputTokens;
    state.cacheReadInputTokens = usage.cacheReadInputTokens;
    state.cacheCreationInputTokens = usage.cacheWriteInputTokens;
  }
}

/** `ConverseStream` events, and Amazon Nova `InvokeModelWithResponseStream` chunks, which share their shape. */
function appendConverseStreamContent(
  { contentBlockStart, contentBlockDelta }: ParsedChunk,
  state: BedrockStreamState,
): void {
  const toolUse = contentBlockStart?.start?.toolUse;
  if (toolUse) {
    startStreamToolCall(state.parts, contentBlockStart.contentBlockIndex, toolUse.toolUseId, toolUse.name);
  }
  const delta = contentBlockDelta?.delta;
  const index = contentBlockDelta?.contentBlockIndex;
  appendStreamPart(state.parts, index, 'text', delta?.text);
  appendStreamPart(state.parts, index, 'tool_call', delta?.toolUse?.input);
  appendStreamPart(state.parts, index, 'reasoning', delta?.reasoningContent?.text);
}

function setStopReason(span: Span, stopReason: string | undefined): void {
  if (stopReason !== undefined) {
    span.setAttribute(GEN_AI_RESPONSE_FINISH_REASONS, JSON.stringify([stopReason]));
  }
}

function pushFinishReason(state: StreamResponseState, reason: unknown): void {
  if (typeof reason === 'string') {
    state.finishReasons.push(reason);
  }
}

function parseRequestBody(body: unknown): ParsedChunk {
  // `InvokeModel` takes the body as a JSON string or as bytes.
  const text = typeof body === 'string' ? body : body instanceof Uint8Array ? textDecoder.decode(body) : undefined;
  if (!text) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function parseChunk(bytes?: Uint8Array): ParsedChunk {
  if (!bytes || !(bytes instanceof Uint8Array)) {
    return null;
  }
  try {
    const str = Buffer.from(bytes).toString('utf-8');
    return JSON.parse(str);
  } catch (err) {
    DEBUG_BUILD && debug.warn('[instrumentation:aws-sdk] failed to parse streamed bedrock chunk', err);
    return null;
  }
}

function processNovaChunk(parsedChunk: ParsedChunk, state: BedrockStreamState): void {
  appendConverseStreamContent(parsedChunk, state);
  const usage = parsedChunk.metadata?.usage;
  if (typeof usage?.inputTokens === 'number') {
    state.promptTokens = usage.inputTokens;
  }
  if (typeof usage?.outputTokens === 'number') {
    state.completionTokens = usage.outputTokens;
  }
  pushFinishReason(state, parsedChunk.messageStop?.stopReason);
}

/** Claude chunks are Anthropic Messages streaming events. */
function processClaudeChunk(parsedChunk: ParsedChunk, state: BedrockStreamState): void {
  const { index, content_block: block, delta } = parsedChunk;
  if (block?.type === 'tool_use') {
    startStreamToolCall(state.parts, index, block.id, block.name);
  }
  appendStreamPart(state.parts, index, 'text', delta?.text);
  appendStreamPart(state.parts, index, 'tool_call', delta?.partial_json);
  appendStreamPart(state.parts, index, 'reasoning', delta?.thinking);
  const inputUsage = parsedChunk.message?.usage;
  if (typeof inputUsage?.cache_read_input_tokens === 'number') {
    state.cacheReadInputTokens = inputUsage.cache_read_input_tokens;
  }
  if (typeof inputUsage?.cache_creation_input_tokens === 'number') {
    state.cacheCreationInputTokens = inputUsage.cache_creation_input_tokens;
  }
  if (typeof inputUsage?.input_tokens === 'number') {
    // Anthropic's `input_tokens` leaves out cache reads and writes, which the conventions count as input.
    state.promptTokens =
      inputUsage.input_tokens + (state.cacheReadInputTokens ?? 0) + (state.cacheCreationInputTokens ?? 0);
  }
  // `message_start` carries only a placeholder output count. The final count arrives in `message_delta`.
  if (typeof parsedChunk.usage?.output_tokens === 'number') {
    state.completionTokens = parsedChunk.usage.output_tokens;
  }
  pushFinishReason(state, parsedChunk.delta?.stop_reason);
}

function processTitanChunk(parsedChunk: ParsedChunk, state: BedrockStreamState): void {
  if (typeof parsedChunk.inputTextTokenCount === 'number') {
    state.promptTokens = parsedChunk.inputTextTokenCount;
  }
  if (typeof parsedChunk.totalOutputTextTokenCount === 'number') {
    state.completionTokens = parsedChunk.totalOutputTextTokenCount;
  }
  pushFinishReason(state, parsedChunk.completionReason);
}

function processLlamaChunk(parsedChunk: ParsedChunk, state: BedrockStreamState): void {
  if (typeof parsedChunk.prompt_token_count === 'number') {
    state.promptTokens = parsedChunk.prompt_token_count;
  }
  if (typeof parsedChunk.generation_token_count === 'number') {
    state.completionTokens = parsedChunk.generation_token_count;
  }
  pushFinishReason(state, parsedChunk.stop_reason);
}

/**
 * Bedrock adds the token counts to the last chunk of a stream. For models that send no counts of their own,
 * this is the only real count.
 */
function processInvocationMetrics(parsedChunk: ParsedChunk, state: StreamResponseState): void {
  const metrics = parsedChunk['amazon-bedrock-invocationMetrics'];
  if (typeof metrics?.inputTokenCount === 'number') {
    state.promptTokens = metrics.inputTokenCount;
  }
  if (typeof metrics?.outputTokenCount === 'number') {
    state.completionTokens = metrics.outputTokenCount;
  }
}

function processMistralChunk(parsedChunk: ParsedChunk, state: BedrockStreamState): void {
  processInvocationMetrics(parsedChunk, state);
  pushFinishReason(state, parsedChunk.outputs?.[0]?.stop_reason);
}

function processCohereChunk(parsedChunk: ParsedChunk, state: BedrockStreamState): void {
  processInvocationMetrics(parsedChunk, state);
  pushFinishReason(state, parsedChunk.generations?.[0]?.finish_reason);
}

function processCohereRChunk(parsedChunk: ParsedChunk, state: BedrockStreamState): void {
  processInvocationMetrics(parsedChunk, state);
  pushFinishReason(state, parsedChunk.finish_reason);
}
