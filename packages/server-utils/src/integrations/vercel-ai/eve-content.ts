import { getActiveSpan, getRootSpan, type Span, type SpanAttributes } from '@sentry/core';
import { _INTERNAL_safeUnref } from '@sentry/core/server';

// eve >= 1.14 strips content from the AI SDK calls it makes unless the app's `otel()` policy allows it, but still
// sends it to `Sentry.eveInstrumentation()`'s handlers. These keep it until the matching `ai` span needs it.

/** The model input eve hands its instrumentation providers on `model.call.started`. */
export type EveModelInput = {
  instructions?: unknown;
  messages?: unknown;
  tools?: unknown;
};

/** A tool call or `decide()` call, from eve's start event to its settle event. */
interface EveCall {
  idempotencyKey: string;
  toolCallId?: string;
  parentSpan?: Span;
  input: unknown;
  span?: Span;
  settled?: boolean;
  outputSent?: boolean;
  result?: unknown;
  waiter?: (result: unknown) => void;
}

/** Saved in eve's session state, so it has to be JSON. */
export interface WaitingEveToolCall {
  idempotencyKey: string;
  toolCallId: string;
  input?: unknown;
}

interface EveRequest {
  calls: Map<string, EveCall>;
  // Keys of finished calls, so a redelivered start event does not start them again.
  finishedKeys: Set<string>;
  callByToolCallId: Map<string, EveCall>;
  // A `decide` span starts under the span that was active when eve sent `decision.started`.
  decisionsByParentSpan: WeakMap<Span, EveCall[]>;
}

// The settle event arrives just after `ai` would end the span. eve gives each provider up to 5s per event, and runs
// providers listed before Sentry's first, so the span waits as long.
const EVE_SETTLED_TIMEOUT_MS = 5000;

// A model call's input and its settle event arrive while its `invoke_agent` span is active.
const eveModelInputBySpan = new WeakMap<Span, EveModelInput>();
const eveModelCallByInvokeAgentSpan = new WeakMap<Span, Span>();
// Per request: providers may reuse tool call ids across responses, and the data is dropped with the request.
const eveRequests = new WeakMap<Span, EveRequest>();
const eveCallBySpan = new WeakMap<Span, EveCall>();
// Spans eve sent the output for, so outputs `ai` withheld may be recorded from the raw result.
const eveContentSpans = new WeakSet<Span>();

export function setEveModelInput(input: EveModelInput): void {
  const span = getActiveSpan();
  // eve 0.x sends the event with empty messages when it withholds content.
  if (span && Array.isArray(input.messages) && input.messages.length) {
    eveModelInputBySpan.set(span, input);
  }
}

/** The model call event with the input eve sent for it, or `undefined` if eve sent none. */
export function withEveModelInput(
  event: Record<string, unknown>,
  invokeAgentSpan: Span | undefined,
): Record<string, unknown> | undefined {
  const input = invokeAgentSpan && eveModelInputBySpan.get(invokeAgentSpan);
  if (!input) {
    return undefined;
  }
  eveModelInputBySpan.delete(invokeAgentSpan);
  return { ...event, ...definedFields(input) };
}

/** Mark a model call built from eve's input, and give its `invoke_agent` span the first input it saw. */
export function markEveModelCall(
  span: Span,
  invokeAgentSpan: Span | undefined,
  inputAttributes: SpanAttributes | undefined,
): void {
  eveContentSpans.add(span);
  if (!invokeAgentSpan) {
    return;
  }
  eveModelCallByInvokeAgentSpan.set(invokeAgentSpan, span);
  if (inputAttributes) {
    invokeAgentSpan.setAttributes(inputAttributes);
  }
}

/**
 * `model.call.settled`. It is not ordered with the end of a streamed model call, so it can only take back the mark
 * when eve withheld the output, and is too late to do so if it arrives after the span ended.
 */
export function settleEveModelCall(outputSent: boolean): void {
  const invokeAgentSpan = getActiveSpan();
  if (!invokeAgentSpan) {
    return;
  }
  eveModelInputBySpan.delete(invokeAgentSpan);
  const span = eveModelCallByInvokeAgentSpan.get(invokeAgentSpan);
  if (!span) {
    return;
  }
  eveModelCallByInvokeAgentSpan.delete(invokeAgentSpan);
  // eve can send the input but withhold the output.
  if (!outputSent) {
    eveContentSpans.delete(span);
  }
}

export function hasEveContent(span: Span | undefined): boolean {
  return !!span && eveContentSpans.has(span);
}

function getEveRequest(span: Span | undefined): EveRequest | undefined {
  return span && eveRequests.get(getRootSpan(span));
}

/** `call.requested` or `decision.started`. A tool call has an id; a decision is claimed in the order it started. */
export function startEveCall(idempotencyKey: string, input: unknown, toolCallId?: string): void {
  const parentSpan = getActiveSpan();
  if (!parentSpan) {
    return;
  }
  const rootSpan = getRootSpan(parentSpan);
  let request = eveRequests.get(rootSpan);
  if (!request) {
    request = {
      calls: new Map(),
      finishedKeys: new Set(),
      callByToolCallId: new Map(),
      decisionsByParentSpan: new WeakMap(),
    };
    eveRequests.set(rootSpan, request);
  }
  if (request.calls.has(idempotencyKey) || request.finishedKeys.has(idempotencyKey)) {
    return;
  }
  const call: EveCall = { idempotencyKey, toolCallId, input };
  request.calls.set(idempotencyKey, call);
  if (toolCallId !== undefined) {
    request.callByToolCallId.set(toolCallId, call);
    return;
  }
  call.parentSpan = parentSpan;
  const decisions = request.decisionsByParentSpan.get(parentSpan);
  if (decisions) {
    decisions.push(call);
  } else {
    request.decisionsByParentSpan.set(parentSpan, [call]);
  }
}

/**
 * `call.settled` or `decision.settled`, with the result in the shape `ai` would have published. A result can carry
 * usage without the output, when eve withholds it.
 */
export function settleEveCall(idempotencyKey: string, result: unknown, outputSent = result !== undefined): void {
  const request = getEveRequest(getActiveSpan());
  const call = request?.calls.get(idempotencyKey);
  if (!request || !call) {
    return;
  }
  call.outputSent = outputSent;
  if (call.waiter) {
    call.waiter(result);
  } else if (call.span?.isRecording()) {
    // A tool can settle before its span ends.
    call.settled = true;
    call.result = result;
  } else {
    // No span claimed it, or its span already ended without waiting.
    finishEveCall(request, call);
  }
}

export function claimEveToolCall(toolCallId: string | undefined): EveCall | undefined {
  const request = getEveRequest(getActiveSpan());
  if (!request || toolCallId === undefined) {
    return undefined;
  }
  const call = request.callByToolCallId.get(toolCallId);
  request.callByToolCallId.delete(toolCallId);
  return call;
}

/** What to keep for a tool call that waits for a person, so the request that resumes it can start it again. */
export function getWaitingEveToolCall(toolCallId: string): WaitingEveToolCall | undefined {
  const call = getEveRequest(getActiveSpan())?.callByToolCallId.get(toolCallId);
  return (
    call && {
      idempotencyKey: call.idempotencyKey,
      toolCallId,
      ...(call.input !== undefined && { input: call.input }),
    }
  );
}

/** The oldest decision eve started under the active span that is still waiting for its `decide` span. */
export function claimEveDecision(): EveCall | undefined {
  const parentSpan = getActiveSpan();
  return parentSpan && getEveRequest(parentSpan)?.decisionsByParentSpan.get(parentSpan)?.shift();
}

export function bindEveCall(span: Span, call: EveCall): void {
  call.span = span;
  eveCallBySpan.set(span, call);
}

/**
 * Hand `done` the result eve sends for this span's call, now or once it arrives (`undefined` if it never does).
 * Without `done`, the call is dropped. Returns `false`, without calling `done`, when the span has no eve call.
 */
export function endEveCall(span: Span, done?: (result: unknown) => void): boolean {
  const call = eveCallBySpan.get(span);
  const request = getEveRequest(span);
  if (!call || !request) {
    return false;
  }
  eveCallBySpan.delete(span);
  if (!done) {
    finishEveCall(request, call);
    return false;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (result: unknown): void => {
    clearTimeout(timer);
    finishEveCall(request, call);
    // eve sent the output, so it is recorded even where `ai` would have stripped it, e.g. an empty tool result.
    if (call.outputSent) {
      eveContentSpans.add(span);
    }
    done(result);
  };
  if (call.settled) {
    finish(call.result);
    return true;
  }
  timer = _INTERNAL_safeUnref(setTimeout(() => finish(undefined), EVE_SETTLED_TIMEOUT_MS));
  call.waiter = finish;
  return true;
}

/**
 * End the spans of the active request that still wait for eve's result. A tool that asks for a sign-in or moves to the
 * background settles in a later request, and serverless may freeze this one before the wait times out.
 */
export function endWaitingEveCalls(): void {
  const calls = getEveRequest(getActiveSpan())?.calls.values() ?? [];
  for (const call of [...calls]) {
    call.waiter?.(undefined);
  }
}

function finishEveCall(request: EveRequest, call: EveCall): void {
  request.calls.delete(call.idempotencyKey);
  request.finishedKeys.add(call.idempotencyKey);
  if (call.toolCallId !== undefined && request.callByToolCallId.get(call.toolCallId) === call) {
    request.callByToolCallId.delete(call.toolCallId);
  }
  const decisions = call.parentSpan && request.decisionsByParentSpan.get(call.parentSpan);
  const index = decisions ? decisions.indexOf(call) : -1;
  if (decisions && index !== -1) {
    decisions.splice(index, 1);
  }
}

function definedFields(object: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/** What the Vercel AI subscriber uses from here, registered by `eveIntegration()` so apps without eve don't ship it. */
export const eveContentHooks = {
  withEveModelInput,
  markEveModelCall,
  claimEveToolCall,
  claimEveDecision,
  bindEveCall,
  endEveCall,
  hasEveContent,
};

export type EveContentHooks = typeof eveContentHooks;
