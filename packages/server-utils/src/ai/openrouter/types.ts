import type { GenAiSpanHooks } from '../core/span-hooks';
import type { GenAiCallOptions } from '../core/utils';

/** The call that `recordInputs`/`recordOutputs` decide on, and that the span hooks get. */
export interface OpenRouterCallInfo {
  /** The gen_ai operation of the call: `chat`, `embeddings` or `decide`. */
  operation: string;
  /** The request body, such as the `chatRequest` passed to `chat.send` or the `requestBody` of `embeddings.generate`. */
  request: Record<string, unknown> | undefined;
}

/**
 * Options for the OpenRouter integration. `onSpanEnd` gets the response the method resolved with, such as a chat
 * completion or the answers of a decision.
 */
export type OpenRouterOptions = GenAiCallOptions<OpenRouterCallInfo> & GenAiSpanHooks<OpenRouterCallInfo>;
