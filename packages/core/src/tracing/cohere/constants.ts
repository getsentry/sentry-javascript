import type { InstrumentedMethodRegistry } from '../ai/utils';

export const COHERE_INTEGRATION_NAME = 'Cohere' as const;

// https://docs.cohere.com/reference/chat
// https://docs.cohere.com/reference/embed
// https://docs.cohere.com/reference/rerank
export const COHERE_METHOD_REGISTRY = {
  chat: { operation: 'chat' },
  chatStream: { operation: 'chat', streaming: true },
  embed: { operation: 'embeddings' },
  rerank: { operation: 'rerank' },
} as const satisfies InstrumentedMethodRegistry;

export const COHERE_SYSTEM_NAME = 'cohere';
