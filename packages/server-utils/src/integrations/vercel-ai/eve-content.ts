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
  // The span a decision was announced under, so its key can be dropped there when it finishes unclaimed.
  parentSpan?: Span;
  input: unknown;
  span?: Span;
  settled?: boolean;
  outputSent?: boolean;
  result?: unknown;
  waiter?: (result: unknown) => void;
}

interface EveRequest {
  calls: Map<string, EveCall>;
  // Keys of finished calls, so a redelivered start event does not start them again.
  finishedKeys: Set<string>;
  keyByToolCallId: Map<string, string>;
  // A `decide` span starts under the span that was active when eve sent `decision.started`.
  decisionKeysByParentSpan: WeakMap<Span, string[]>;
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

function getEveRequest(span: Span | undefined, create = false): EveRequest | undefined {
  if (!span) {
    return undefined;
  }
  const rootSpan = getRootSpan(span);
  let request = eveRequests.get(rootSpan);
  if (!request && create) {
    request = {
      calls: new Map(),
      finishedKeys: new Set(),
      keyByToolCallId: new Map(),
      decisionKeysByParentSpan: new WeakMap(),
    };
    eveRequests.set(rootSpan, request);
  }
  return request;
}

/** `call.requested` or `decision.started`. A tool call has an id; a decision is claimed in the order it started. */
export function startEveCall(idempotencyKey: string, input: unknown, toolCallId?: string): void {
  const parentSpan = getActiveSpan();
  const request = getEveRequest(parentSpan, true);
  if (!parentSpan || !request) {
    return;
  }
  // A redelivered start event must not replace or restart a call.
  if (request.calls.has(idempotencyKey) || request.finishedKeys.has(idempotencyKey)) {
    return;
  }
  request.calls.set(idempotencyKey, {
    idempotencyKey,
    toolCallId,
    input,
    parentSpan: toolCallId === undefined ? parentSpan : undefined,
  });
  if (toolCallId !== undefined) {
    request.keyByToolCallId.set(toolCallId, idempotencyKey);
    return;
  }
  const keys = request.decisionKeysByParentSpan.get(parentSpan);
  if (keys) {
    keys.push(idempotencyKey);
  } else {
    request.decisionKeysByParentSpan.set(parentSpan, [idempotencyKey]);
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
    finishEveCall(request, idempotencyKey);
    if (call.toolCallId !== undefined) {
      request.keyByToolCallId.delete(call.toolCallId);
    }
  }
}

export function claimEveToolCall(toolCallId: string | undefined): EveCall | undefined {
  const request = getEveRequest(getActiveSpan());
  const idempotencyKey = toolCallId && request?.keyByToolCallId.get(toolCallId);
  if (!request || !idempotencyKey) {
    return undefined;
  }
  request.keyByToolCallId.delete(toolCallId);
  return request.calls.get(idempotencyKey);
}

/** The oldest decision eve started under the active span that is still waiting for its `decide` span. */
export function claimEveDecision(): EveCall | undefined {
  const parentSpan = getActiveSpan();
  const request = getEveRequest(parentSpan);
  const keys = parentSpan && request?.decisionKeysByParentSpan.get(parentSpan);
  for (let key = keys?.shift(); key !== undefined; key = keys?.shift()) {
    const call = request?.calls.get(key);
    if (call) {
      return call;
    }
  }
  return undefined;
}

export function bindEveCall(span: Span, call: EveCall): void {
  call.span = span;
  eveCallBySpan.set(span, call);
}

/**
 * Hand `done` the result eve sends for this span's call, now or once it arrives (`undefined` if it never does).
 * Returns `false`, without calling `done`, when the span has no eve call.
 */
export function waitForEveCall(span: Span, done: (result: unknown) => void): boolean {
  const call = eveCallBySpan.get(span);
  const request = getEveRequest(span);
  if (!call || !request) {
    return false;
  }
  eveCallBySpan.delete(span);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finish = (result: unknown): void => {
    clearTimeout(timer);
    finishEveCall(request, call.idempotencyKey);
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

export function releaseEveCall(span: Span): void {
  const call = eveCallBySpan.get(span);
  if (call) {
    eveCallBySpan.delete(span);
    const request = getEveRequest(span);
    if (request) {
      finishEveCall(request, call.idempotencyKey);
    }
  }
}

function finishEveCall(request: EveRequest, idempotencyKey: string): void {
  const call = request.calls.get(idempotencyKey);
  request.calls.delete(idempotencyKey);
  request.finishedKeys.add(idempotencyKey);
  const keys = call?.parentSpan && request.decisionKeysByParentSpan.get(call.parentSpan);
  const index = keys ? keys.indexOf(idempotencyKey) : -1;
  if (keys && index !== -1) {
    keys.splice(index, 1);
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
  waitForEveCall,
  releaseEveCall,
  hasEveContent,
};

export type EveContentHooks = typeof eveContentHooks;
