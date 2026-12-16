/**
 * The parts of eve's instrumentation events (`eve/instrumentation`, eve >= 1.14) that are read here. Typed structurally,
 * so the SDK has no dependency on eve.
 */

export interface EveScope {
  sessionId: string;
  // Optional in eve < 1.14's types, which these handlers ignore.
  runId?: string;
  attempt?: number;
  functionId?: string;
}

export interface EveUsage {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number };
  costUsd?: number;
}

export interface EveContentPart {
  type: string;
  text?: string;
  callId?: string;
  toolName?: string;
  input?: unknown;
}

export interface EveModelInput {
  instructions?: unknown;
  messages?: unknown;
  tools?: unknown;
}

/** eve's `InstrumentationState`: durable JSON carried from an operation's start event to its terminal event. */
export interface EveHandlerContext {
  state?: { get(): unknown; set(value: unknown): void };
}

/** `cancelled` is eve's own cancellation of a turn, which is not an error event. */
export type EveSpanStatus = 'ok' | 'cancelled' | 'internal_error';
