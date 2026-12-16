export const TANSTACK_AI_INTEGRATION_NAME = 'TanStackAI' as const;

export const TANSTACK_AI_ORIGIN = 'auto.ai.tanstack_ai';

// The chunks that carry model output. The adapters send `RUN_STARTED` before the provider answers.
export const OUTPUT_CHUNK_TYPES: ReadonlySet<unknown> = new Set([
  'TEXT_MESSAGE_CONTENT',
  'TOOL_CALL_START',
  'REASONING_MESSAGE_CONTENT',
]);

/**
 * Marks our middleware, so a `chat()` call that already has it does not get a second one.
 * `Symbol.for`, so that two copies of the SDK in one process see each other's middleware.
 */
export const TANSTACK_AI_MIDDLEWARE_BRAND = Symbol.for('sentry.tanstack-ai.middleware');
