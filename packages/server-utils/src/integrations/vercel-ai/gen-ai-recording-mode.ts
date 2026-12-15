import { type Client, getActiveSpan, LRUMap, type Span } from '@sentry/core';
import { _INTERNAL_safeUnref } from '@sentry/core/server';

const eveRecordingClients = new WeakSet<Client>();

/** The model input eve hands its instrumentation providers on `model.call.started`. */
export type EveModelInput = {
  instructions?: unknown;
  messages?: unknown;
  tools?: unknown;
};

// eve >= 1.14 strips content from AI SDK calls unless the app's `otel()` policy allows it, but still sends it to
// `Sentry.eveInstrumentation()`'s handlers. A model call's input arrives while its `invoke_agent` span is active,
// and a tool's arguments arrive before its `execute_tool` span starts.
const eveModelInputBySpan = new WeakMap<Span, EveModelInput>();
const eveToolInputByCallId = new LRUMap<string, unknown>(1000);
// A tool's output arrives in `call.settled` just after `ai` would end its `execute_tool` span, so the span waits for it.
// `call.settled` has no call id, only the idempotency key `call.requested` shares.
const eveToolCallIdByKey = new LRUMap<string, string>(1000);
const eveToolOutputByCallId = new LRUMap<string, unknown>(1000);
const eveToolOutputWaiters = new Map<string, (output: unknown) => void>();
const EVE_TOOL_OUTPUT_TIMEOUT_MS = 1000;
// Spans eve sent content for, so outputs `ai` withheld may be recorded from the raw result.
const eveContentSpans = new WeakSet<Span>();

/**
 * Mark this client as running under eve, so the Vercel AI channel subscriber records gen_ai
 * inputs/outputs by default, as far as `ai` still provides them.
 *
 * eve stamps every AI SDK call with `recordInputs`/`recordOutputs: false` as its framework default
 * (its content-capture default is "public conversations only"). That per-call flag on the
 * `ai:telemetry` channel event otherwise outranks the global `dataCollection.genAI` setting, so
 * message content would be dropped even when the user wants it. In this mode the per-call flag is
 * treated as eve's default rather than an end-user decision: an explicit `recordInputs`/`recordOutputs`
 * on the integration or a `dataCollection.genAI` setting still takes precedence.
 *
 * `ai` >= 7.0.163 strips content from calls with these flags set to false and publishes no channel result. The
 * subscriber then reads the result itself and honors the per-call flags, unless eve sent the call's content to
 * Sentry's provider. eve 1.0.0-rc.10 to 1.13 sets the flags from `Sentry.eveInstrumentation()`'s `tracePolicy`, and
 * eve >= 1.14 from the app's `otel({ tracePolicy })`.
 */
export function markEveGenAiRecordingDefault(client: Client): void {
  eveRecordingClients.add(client);
}

export function isEveGenAiRecordingDefault(client: Client): boolean {
  return eveRecordingClients.has(client);
}

/** Keep the input eve sent for the model call about to start under the active `invoke_agent` span. */
export function setEveModelInput(input: EveModelInput): void {
  const span = getActiveSpan();
  // eve 0.x sends the event with empty messages when it withholds content.
  if (span && Array.isArray(input.messages) && input.messages.length) {
    eveModelInputBySpan.set(span, input);
  }
}

export function getEveModelInput(invokeAgentSpan: Span | undefined): EveModelInput | undefined {
  return invokeAgentSpan && eveModelInputBySpan.get(invokeAgentSpan);
}

export function setEveToolCall(toolCallId: string, idempotencyKey: string, input: unknown): void {
  eveToolCallIdByKey.set(idempotencyKey, toolCallId);
  if (input !== undefined) {
    eveToolInputByCallId.set(toolCallId, input);
  }
}

export function settleEveToolCall(idempotencyKey: string, output: unknown): void {
  const toolCallId = eveToolCallIdByKey.remove(idempotencyKey);
  if (!toolCallId || output === undefined) {
    return;
  }
  const waiter = eveToolOutputWaiters.get(toolCallId);
  if (waiter) {
    waiter(output);
  } else {
    eveToolOutputByCallId.set(toolCallId, output);
  }
}

/**
 * Hand `done` the output eve sends for this tool call, now or once it arrives. Returns `false`, without calling `done`,
 * when eve sent nothing for the call.
 */
export function waitForEveToolOutput(toolCallId: string, done: (output: unknown) => void): boolean {
  const output = eveToolOutputByCallId.remove(toolCallId);
  if (output !== undefined) {
    done(output);
    return true;
  }
  if (!eveToolCallIdByKey.values().includes(toolCallId)) {
    return false;
  }
  const finish = (eveOutput: unknown): void => {
    clearTimeout(timer);
    eveToolOutputWaiters.delete(toolCallId);
    done(eveOutput);
  };
  const timer = _INTERNAL_safeUnref(setTimeout(() => finish(undefined), EVE_TOOL_OUTPUT_TIMEOUT_MS));
  eveToolOutputWaiters.set(toolCallId, finish);
  return true;
}

export function takeEveToolInput(toolCallId: string | undefined): unknown {
  return toolCallId ? eveToolInputByCallId.remove(toolCallId) : undefined;
}

export function markEveContent(span: Span): void {
  eveContentSpans.add(span);
}

export function hasEveContent(span: Span | undefined): boolean {
  return !!span && eveContentSpans.has(span);
}
