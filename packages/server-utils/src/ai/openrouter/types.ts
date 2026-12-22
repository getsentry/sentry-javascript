import type { GenAiSpanHooks } from '../core/span-hooks';
import type { GenAiCallOptions } from '../core/utils';

/** The call that `recordInputs`/`recordOutputs` decide on, and that the span hooks get. */
export interface OpenRouterCallInfo {
  /** The gen_ai operation of the call, such as `chat`. */
  operation: string;
  /** The request body, such as the `chatRequest` passed to `chat.send` or the `responsesRequest` of `responses.send`. */
  request: Record<string, unknown> | undefined;
}

/**
 * Options for the OpenRouter integration. `onSpanEnd` gets the response the method resolved with, such as a chat
 * completion.
 */
export type OpenRouterOptions = GenAiCallOptions<OpenRouterCallInfo> & GenAiSpanHooks<OpenRouterCallInfo>;
