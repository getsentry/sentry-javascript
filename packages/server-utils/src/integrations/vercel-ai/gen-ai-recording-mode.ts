import { type Client, getActiveSpan, getRootSpan, type Span } from '@sentry/core';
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

// A tool's output arrives in `call.settled` just after `ai` would end its `execute_tool` span, so the span waits for it.
interface EveToolCalls {
  inputs: Map<string, unknown>;
  // `call.settled` has no call id, only the idempotency key `call.requested` shares.
  callIdByKey: Map<string, string>;
  pending: Set<string>;
  outputs: Map<string, unknown>;
  waiters: Map<string, (output: unknown) => void>;
}
// Per request: providers may reuse tool call ids across responses, and the data is dropped with the request.
const eveToolCallsByRootSpan = new WeakMap<Span, EveToolCalls>();
const EVE_SETTLED_TIMEOUT_MS = 1000;
/** A `decide()` call eve announced on `decision.started`, waiting for its `ai` span. */
type EveDecision = { idempotencyKey: string; input: Record<string, unknown> };
// By the span active when eve sent `decision.started`, which is the parent of the `decide` span that follows.
const eveDecisionsByParentSpan = new WeakMap<Span, EveDecision[]>();
// `decision.settled` arrives just after `ai` would end the `decide` span, so the span waits for it.
const eveDecisionKeyBySpan = new WeakMap<Span, string>();
const eveDecisionWaiters = new Map<string, (result: unknown) => void>();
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

function getEveToolCalls(span: Span | undefined, create = false): EveToolCalls | undefined {
  if (!span) {
    return undefined;
  }
  const rootSpan = getRootSpan(span);
  let calls = eveToolCallsByRootSpan.get(rootSpan);
  if (!calls && create) {
    calls = { inputs: new Map(), callIdByKey: new Map(), pending: new Set(), outputs: new Map(), waiters: new Map() };
    eveToolCallsByRootSpan.set(rootSpan, calls);
  }
  return calls;
}

export function setEveToolCall(toolCallId: string, idempotencyKey: string, input: unknown): void {
  const calls = getEveToolCalls(getActiveSpan(), true);
  if (!calls) {
    return;
  }
  calls.callIdByKey.set(idempotencyKey, toolCallId);
  calls.pending.add(toolCallId);
  if (input !== undefined) {
    calls.inputs.set(toolCallId, input);
  }
}

export function settleEveToolCall(idempotencyKey: string, output: unknown): void {
  const calls = getEveToolCalls(getActiveSpan());
  const toolCallId = calls?.callIdByKey.get(idempotencyKey);
  if (!calls || !toolCallId) {
    return;
  }
  calls.callIdByKey.delete(idempotencyKey);
  calls.pending.delete(toolCallId);
  const waiter = calls.waiters.get(toolCallId);
  if (waiter) {
    waiter(output);
  } else if (output !== undefined) {
    calls.outputs.set(toolCallId, output);
  }
}

/**
 * Hand `done` the output eve sends for this tool call, now or once it arrives (`undefined` if it never does). Returns
 * `false`, without calling `done`, when eve is not going to send one.
 */
export function waitForEveToolOutput(
  span: Span | undefined,
  toolCallId: string,
  done: (output: unknown) => void,
): boolean {
  const calls = getEveToolCalls(span);
  if (!calls) {
    return false;
  }
  if (calls.outputs.has(toolCallId)) {
    const output = calls.outputs.get(toolCallId);
    calls.outputs.delete(toolCallId);
    done(output);
    return true;
  }
  if (!calls.pending.has(toolCallId)) {
    return false;
  }
  addSettledWaiter(calls.waiters, toolCallId, done);
  return true;
}

export function takeEveToolInput(toolCallId: string | undefined): unknown {
  if (!toolCallId) {
    return undefined;
  }
  const calls = getEveToolCalls(getActiveSpan());
  const input = calls?.inputs.get(toolCallId);
  calls?.inputs.delete(toolCallId);
  return input;
}

export function startEveDecision(idempotencyKey: string, input: Record<string, unknown>): void {
  const span = getActiveSpan();
  if (!span) {
    return;
  }
  const decisions = eveDecisionsByParentSpan.get(span);
  if (decisions) {
    decisions.push({ idempotencyKey, input });
  } else {
    eveDecisionsByParentSpan.set(span, [{ idempotencyKey, input }]);
  }
}

/** Claim the oldest decision eve started under the active span for the `decide` span about to start. */
export function takeEveDecision(): EveDecision | undefined {
  const span = getActiveSpan();
  return span && eveDecisionsByParentSpan.get(span)?.shift();
}

export function setEveDecisionSpan(span: Span, idempotencyKey: string): void {
  eveContentSpans.add(span);
  eveDecisionKeyBySpan.set(span, idempotencyKey);
}

export function settleEveDecision(idempotencyKey: string, result: unknown): void {
  const span = getActiveSpan();
  const decisions = span && eveDecisionsByParentSpan.get(span);
  // A decision that failed before `ai` started its span is never claimed.
  const index = decisions ? decisions.findIndex(decision => decision.idempotencyKey === idempotencyKey) : -1;
  if (decisions && index !== -1) {
    decisions.splice(index, 1);
  }
  eveDecisionWaiters.get(idempotencyKey)?.(result);
}

/**
 * Hand `done` the result eve sends for this `decide` span once it arrives (`undefined` if it never does). Returns
 * `false`, without calling `done`, when the span has no eve decision.
 */
export function waitForEveDecision(span: Span, done: (result: unknown) => void): boolean {
  const idempotencyKey = eveDecisionKeyBySpan.get(span);
  if (!idempotencyKey) {
    return false;
  }
  addSettledWaiter(eveDecisionWaiters, idempotencyKey, done);
  return true;
}

function addSettledWaiter(
  waiters: Map<string, (value: unknown) => void>,
  key: string,
  done: (value: unknown) => void,
): void {
  const finish = (value: unknown): void => {
    clearTimeout(timer);
    waiters.delete(key);
    done(value);
  };
  const timer = _INTERNAL_safeUnref(setTimeout(() => finish(undefined), EVE_SETTLED_TIMEOUT_MS));
  waiters.set(key, finish);
}

export function markEveContent(span: Span): void {
  eveContentSpans.add(span);
}

export function hasEveContent(span: Span | undefined): boolean {
  return !!span && eveContentSpans.has(span);
}
