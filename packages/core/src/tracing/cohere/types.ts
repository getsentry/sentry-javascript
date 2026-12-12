export interface CohereOptions {
  /**
   * Enable or disable input recording.
   */
  recordInputs?: boolean;
  /**
   * Enable or disable output recording.
   */
  recordOutputs?: boolean;
  /**
   * Enable or disable truncation of recorded input messages.
   * Defaults to `true`.
   */
  enableTruncation?: boolean;
}

export type CohereTokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  billed_units?: {
    input_tokens?: number;
    output_tokens?: number;
  };
  tokens?: {
    input_tokens?: number;
    output_tokens?: number;
  };
};

export type CohereChatMessage = {
  role: 'USER' | 'CHATBOT' | 'SYSTEM' | string;
  message?: string;
  content?: string | unknown[];
};

export type CohereChatResponse = {
  text?: string;
  generation_id?: string;
  meta?: {
    tokens?: {
      input_tokens?: number;
      output_tokens?: number;
    };
    billed_units?: {
      input_tokens?: number;
      output_tokens?: number;
    };
  };
  tool_calls?: Array<{
    name: string;
    parameters: Record<string, unknown>;
  }>;
};

export type CohereEmbedResponse = {
  embeddings?: unknown;
  meta?: {
    tokens?: {
      input_tokens?: number;
      output_tokens?: number;
    };
    billed_units?: {
      input_tokens?: number;
    };
  };
};

export type CohereRerankResponse = {
  results?: Array<{
    index: number;
    relevance_score: number;
  }>;
  meta?: {
    tokens?: {
      input_tokens?: number;
      output_tokens?: number;
    };
    billed_units?: {
      search_units?: number;
    };
  };
};

export type CohereResponse = CohereChatResponse | CohereEmbedResponse | CohereRerankResponse;
