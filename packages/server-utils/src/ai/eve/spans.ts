import { GEN_AI_OPERATION_NAME, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import type { Span, SpanAttributes, SpanTimeInput } from '@sentry/core';
import {
  captureException,
  getActiveSpan,
  getClient,
  getRootSpan,
  SPAN_STATUS_ERROR,
  startInactiveSpan,
  withActiveSpan,
} from '@sentry/core';
import { _INTERNAL_safeUnref } from '@sentry/core/server';
import { runGenAiSpanEnd, runGenAiSpanStart } from '../core/span-hooks';
import { getGenAiSpanOp, resolveGenAiCallRecording } from '../core/utils';
import type { GenAiOptions } from '../core/utils';
import { getVercelAiOptions } from '../../integrations/vercel-ai/options';
import type { VercelAiCallInfo } from '../../integrations/vercel-ai/vercel-ai-dc-subscriber';
import { EVE_ORIGIN, MAX_TRACKED_EVE_SPANS } from './constants';
import type { EveScope, EveSpanStatus } from './types';
import { isTurnCancellation } from './utils';

export interface EveSpan {
  span: Span;
  /** The Vercel AI call info that `recordInputs`/`recordOutputs` and the span hooks get. */
  call: VercelAiCallInfo;
  recording: Required<GenAiOptions>;
  /** When the work ended, if that was before the event that ends the span. It wins over that event's time. */
  endTime?: number;
  /** How the work ended, if it failed before the event that ends the span. */
  status?: EveSpanStatus;
  error?: unknown;
  /** Ends a span whose work ended, if the event that ends it never comes. */
  endTimer?: ReturnType<typeof setTimeout>;
  /** Whether a run's input is recorded yet: the input of its first model call. */
  inputRecorded?: boolean;
  /** The inputs of the tool calls a run requested, kept only while the run is open. */
  toolInputs?: Map<string, unknown>;
}

// Bounded, because a span's terminal event may never come. A full map ends its oldest span to make room.
const spans = new Map<string, EveSpan>();
// eve calls `ai` with its agent name, or the `functionId` of an `otel()` file, as `functionId`.
const eveFunctionIds = new Set<string>();
// eve sends `model.call.started` right before the `ai` model call, in the same request.
const modelCallSpansByRequest = new WeakMap<Span, Span>();
// The model of each eve `decide()` between `decision.started` and `decision.settled`, by eve's key.
const pendingDecisions = new Map<string, string>();
const capturedToolSpans = new WeakSet<Span>();
// Spans whose work ended and that wait for their terminal event.
const pendingSpans = new Set<string>();

export function runKey(scope: EveScope): string {
  return `${scope.sessionId}:${scope.runId}:${scope.attempt}`;
}

export function addEveFunctionId(functionId: string | undefined): void {
  if (functionId) {
    eveFunctionIds.add(functionId);
  }
}

function getRequestSpan(): Span | undefined {
  const activeSpan = getActiveSpan();
  return activeSpan && getRootSpan(activeSpan);
}

/** The recording decision of a call, made the way the Vercel AI integration makes it for its own spans. */
export function getEveRecording(call: VercelAiCallInfo): Required<GenAiOptions> {
  return resolveGenAiCallRecording(getVercelAiOptions(getClient()), call);
}

/** Start a span for `key`, or return the one already open for it. */
export function startEveSpan(
  key: string,
  operation: string,
  name: string,
  options: {
    call: VercelAiCallInfo;
    recording: Required<GenAiOptions>;
    attributes: SpanAttributes;
    parentSpan?: Span;
    startTime?: SpanTimeInput;
  },
): EveSpan {
  const open = spans.get(key);
  if (open) {
    return open;
  }
  const span = startInactiveSpan({
    name,
    op: getGenAiSpanOp(operation),
    parentSpan: options.parentSpan,
    startTime: options.startTime,
    attributes: { [SENTRY_ORIGIN]: EVE_ORIGIN, [GEN_AI_OPERATION_NAME]: operation, ...options.attributes },
  });
  runGenAiSpanStart(getVercelAiOptions(getClient()), span, options.call);
  if (spans.size >= MAX_TRACKED_EVE_SPANS) {
    const oldest = spans.keys().next();
    if (!oldest.done) {
      endEveSpan(oldest.value);
    }
  }
  const started: EveSpan = { span, call: options.call, recording: options.recording };
  spans.set(key, started);
  return started;
}

export function getEveSpan(key: string): EveSpan | undefined {
  return spans.get(key);
}

interface EndOptions {
  status?: EveSpanStatus;
  error?: unknown;
  attributes?: SpanAttributes;
  endTime?: SpanTimeInput;
}

function finishEveSpan(open: EveSpan, options: EndOptions): void {
  const { attributes, endTime } = options;
  // A failure the work reported wins over an event that does not report one.
  const status = options.status !== undefined && options.status !== 'ok' ? options.status : (open.status ?? 'ok');
  const error = options.error ?? open.error;
  clearTimeout(open.endTimer);
  open.span.setAttributes(attributes ?? {});
  if (status !== 'ok') {
    open.span.setStatus({ code: SPAN_STATUS_ERROR, message: status });
  }
  runGenAiSpanEnd(
    getVercelAiOptions(getClient()),
    open.span,
    open.call,
    status === 'ok' ? {} : { error: error ?? status },
  );
  open.span.end(open.endTime ?? endTime);
}

/** Wait for the event that ends `key`'s span for at most `timeoutMs`, and end it then. */
export function endEveSpanLater(key: string, timeoutMs: number): void {
  const open = spans.get(key);
  if (open) {
    clearTimeout(open.endTimer);
    open.endTimer = _INTERNAL_safeUnref(setTimeout(() => endEveSpan(key), timeoutMs));
    pendingSpans.add(key);
  }
}

/** End the spans that wait for their terminal event, with what their work recorded. */
export function endPendingEveSpans(): void {
  for (const key of pendingSpans) {
    endEveSpan(key);
  }
}

export function endEveSpan(key: string, options: EndOptions = {}): void {
  pendingSpans.delete(key);
  const open = spans.get(key);
  spans.delete(key);
  if (open) {
    finishEveSpan(open, options);
  }
}

export function setModelCallSpan(span: Span): void {
  const requestSpan = getRequestSpan();
  if (requestSpan) {
    modelCallSpansByRequest.set(requestSpan, span);
  }
}

export function clearModelCallSpan(span: Span): void {
  const requestSpan = getRequestSpan();
  if (requestSpan && modelCallSpansByRequest.get(requestSpan) === span) {
    modelCallSpansByRequest.delete(requestSpan);
  }
}

export function addPendingDecision(key: string, modelId: string): void {
  pendingDecisions.set(key, modelId);
}

export function removePendingDecision(key: string): void {
  pendingDecisions.delete(key);
}

/**
 * eve's `decide()` calls `ai` with no `functionId`, right after `decision.started` and before `decision.settled`. An
 * `ai` decide for a model eve is deciding with in that window is eve's. Taking another session's entry is harmless,
 * since that one is eve's too; only a user's own decide on the same model, inside that window, would be skipped.
 */
function takePendingDecision(modelId: unknown): boolean {
  for (const [key, decisionModelId] of pendingDecisions) {
    if (decisionModelId === modelId) {
      pendingDecisions.delete(key);
      return true;
    }
  }
  return false;
}

export function isEveFunctionCall(event: Record<string, unknown>): boolean {
  // eve sets both recording flags on every `ai` call it makes.
  return (
    typeof event.functionId === 'string' &&
    eveFunctionIds.has(event.functionId) &&
    typeof event.recordInputs === 'boolean' &&
    typeof event.recordOutputs === 'boolean'
  );
}

/** Whether an `ai:telemetry` call is one eve made, which the eve events record instead. */
export function isEveAiSdkCall(type: string, event: Record<string, unknown>): boolean {
  return (
    isEveFunctionCall(event) ||
    (type === 'experimental_decide' && pendingDecisions.size > 0 && takePendingDecision(event.modelId))
  );
}

/** Capture a tool's error once, unless it is eve cancelling the turn. */
export function captureToolError(span: Span, error: unknown, code?: string): void {
  if (capturedToolSpans.has(span) || isTurnCancellation(error)) {
    return;
  }
  capturedToolSpans.add(span);
  // Under the tool's span, so the error is linked to it wherever eve reports it.
  withActiveSpan(span, () => {
    captureException(error, {
      mechanism: { type: EVE_ORIGIN, handled: false },
      captureContext: code ? { contexts: { eve: { error_code: code } } } : undefined,
    });
  });
}

/**
 * Run one of eve's model calls with its `generate_content` span active, so the provider request nests under it.
 * Returns `undefined` for a call eve did not make.
 *
 * `ai` retries a model call by running this hook again. eve then settles the failed attempt and starts the retry's
 * `generate_content` span from inside the hook, after this lookup, so a retry runs without its span active.
 */
export function runInEveModelCallSpan<T>(
  event: Record<string, unknown>,
  execute: () => PromiseLike<T>,
): PromiseLike<T> | undefined {
  if (!isEveFunctionCall(event)) {
    return undefined;
  }
  const requestSpan = getRequestSpan();
  const span = requestSpan && modelCallSpansByRequest.get(requestSpan);
  if (!requestSpan || !span) {
    return undefined;
  }
  modelCallSpansByRequest.delete(requestSpan);
  return withActiveSpan(span, execute);
}
