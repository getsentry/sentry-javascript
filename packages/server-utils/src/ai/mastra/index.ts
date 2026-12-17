import type { Span, SpanTimeInput } from '@sentry/core';
import {
  debug,
  flush as sentryFlush,
  getActiveSpan,
  getClient,
  LRUMap,
  SPAN_STATUS_ERROR,
  startInactiveSpan,
  timestampInSeconds,
} from '@sentry/core';
import {
  GEN_AI_CONVERSATION_ID,
  GEN_AI_RESPONSE_MODEL,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { DEBUG_BUILD } from '../../debug-build';
import type { GenAiSpanHooks, GenAiSpanResult } from '../core/span-hooks';
import { runGenAiSpanEnd, runGenAiSpanStart } from '../core/span-hooks';
import type { GenAiCallOptions } from '../core/utils';
import { resolveGenAiCallRecording } from '../core/utils';
import {
  getOperation,
  getSpanAttributes,
  getSpanName,
  getUsageAttributes,
  isExportedSpanType,
  mergeUsageAttributes,
  type AttributeRecordingOptions,
  type SpanAttributes,
} from './utils';
import {
  AGENT_SPAN_TYPES,
  MASTRA_EXPORTER_BRAND,
  MASTRA_EXPORTER_NAME,
  MASTRA_ORIGIN,
  MAX_TRACKED_MASTRA_SPANS,
  MODEL_SPAN_TYPES,
} from './constants';
import type { ClassifierEvaluationCall } from './classifier-evaluation';
import { takeStartingClassifierEvaluation } from './classifier-evaluation';
import { registerMastraSpan, unregisterMastraSpan } from './span-registry';
import type {
  MastraExportedSpan,
  MastraExporterInitOptions,
  MastraObservabilityExporter,
  MastraSpanOutputProcessor,
  MastraSpanType,
  MastraTracingEvent,
} from './types';

/** The span that `recordInputs`/`recordOutputs` decide on, and that the span hooks get. */
export interface MastraCallInfo {
  /** The Mastra span as exported, when it starts. */
  span: MastraExportedSpan;
}

/**
 * `recordInputs`/`recordOutputs` and `onSpanStart` run when the exporter receives the start of a Mastra
 * span, and `onSpanEnd` when it receives its end, not in the async context of the code that started it.
 * `onSpanEnd` gets the Mastra span as exported when it ends, with its output, unless it failed or the
 * exporter ended it early, on shutdown or when too many spans are open at once.
 */
export type MastraExporterOptions = GenAiCallOptions<MastraCallInfo> &
  GenAiSpanHooks<MastraCallInfo, MastraExportedSpan>;

interface TrackedSpan {
  span: Span;
  call: MastraCallInfo;
  spanType: MastraSpanType;
  usage: SpanAttributes;
  recordingOptions: AttributeRecordingOptions;
  /** Nearest `agent_run` above a classifier evaluation, looked up on start: the agent can end first. */
  ancestorAgentName?: string;
  evaluation?: ClassifierEvaluationCall;
}

const FLUSH_TIMEOUT_MS = 2000;

/** Bound on the skipped-span parent walk; a cyclic chain from Mastra would otherwise hang the process. */
const MAX_PARENT_WALK_DEPTH = 100;

/**
 * Mastra `ObservabilityExporter` that turns tracing events into Sentry spans.
 *
 * Never calls `Sentry.init()` / `Sentry.close()` — the community `@mastra/sentry` package does both
 * and replaces the app's client. No `@mastra/*` or `node:` imports.
 */
export class SentryMastraExporter implements MastraObservabilityExporter {
  public name = MASTRA_EXPORTER_NAME;

  public readonly [MASTRA_EXPORTER_BRAND] = true;

  private readonly _spans = new LRUMap<string, TrackedSpan>(MAX_TRACKED_MASTRA_SPANS);
  /**
   * Dropped span id -> parent id, for re-parenting descendants. A dropped span with no parent maps to
   * its own id: `LRUMap.remove` only deletes truthy values, so an empty-string sentinel would never be
   * evicted and would eventually fill the map, while a self-reference can never be a real parent id.
   */
  private readonly _skipped = new LRUMap<string, string>(MAX_TRACKED_MASTRA_SPANS);
  private readonly _options: MastraExporterOptions;
  private _spanOutputProcessors: MastraSpanOutputProcessor[] = [];

  public constructor(options: MastraExporterOptions = {}) {
    this._options = options;
  }

  /** Called by Mastra with the config of the observability instance this exporter belongs to. */
  public init(options: MastraExporterInitOptions): void {
    this._spanOutputProcessors = options.config?.spanOutputProcessors ?? [];
  }

  /** Mastra's interface is async; the work is synchronous. */
  public async exportTracingEvent(event: MastraTracingEvent): Promise<void> {
    if (!getClient()) {
      return;
    }

    try {
      this._handleEvent(event);
    } catch (error) {
      DEBUG_BUILD && debug.error('[Mastra] failed to export tracing event', error);
    }
  }

  /** Flush without closing the client — the app still owns it. */
  public async flush(): Promise<void> {
    await sentryFlush(FLUSH_TIMEOUT_MS);
  }

  /** End open spans, then flush. Does not close the Sentry client. */
  public async shutdown(): Promise<void> {
    for (const id of this._spans.keys()) {
      unregisterMastraSpan(id);
    }
    for (const tracked of this._spans.values()) {
      this._endSpan(tracked, {});
    }
    this._spans.clear();
    this._skipped.clear();
    await this.flush();
  }

  private _handleEvent(event: MastraTracingEvent): void {
    const span = event.exportedSpan;

    if (span.isEvent) {
      return;
    }

    // Unmapped types are recorded so children re-parent onto a surviving ancestor.
    if (!isExportedSpanType(span.type)) {
      if (event.type === 'span_started') {
        this._skipped.set(span.id, span.parentSpanId ?? span.id);
      } else if (event.type === 'span_ended') {
        this._skipped.remove(span.id);
      }
      return;
    }

    switch (event.type) {
      case 'span_started':
        this._onSpanStarted(span);
        break;
      case 'span_updated':
        this._onSpanUpdated(span);
        break;
      case 'span_ended':
        this._onSpanEnded(span);
        break;
    }
  }

  private _onSpanStarted(span: MastraExportedSpan): void {
    // Per span, not in the constructor: the exporter can be constructed before `Sentry.init()`, when
    // `dataCollection.genAI` does not exist yet.
    const call: MastraCallInfo = { span };
    const recordingOptions = resolveGenAiCallRecording(this._options, call);
    const parentId = this._resolveParentId(span.parentSpanId);
    const parentSpan = parentId ? this._spans.get(parentId)?.span : undefined;
    const activeSpan = getActiveSpan();
    const ancestorAgentName =
      span.type === 'classifier_evaluation' && span.entityType !== 'agent'
        ? this._findAncestorAgentName(parentId)
        : undefined;

    const sentrySpan = startInactiveSpan({
      name: getSpanName(span),
      startTime: span.startTime,
      // Prefer the Mastra parent so the tree stays together; else the active request span.
      parentSpan: parentSpan ?? activeSpan,
      attributes: {
        ...getSpanAttributes(span, recordingOptions, ancestorAgentName),
        // Only on start, so the id from `Sentry.setConversationId()`, applied on `spanStart`, is kept.
        [GEN_AI_CONVERSATION_ID]: span.attributes?.conversationId ?? span.metadata?.threadId,
        [SENTRY_OP]: getOperation(span.type)?.op,
        [SENTRY_ORIGIN]: MASTRA_ORIGIN,
      },
    });
    runGenAiSpanStart(this._options, sentrySpan, call);

    const evaluation = span.type === 'classifier_evaluation' ? takeStartingClassifierEvaluation() : undefined;
    if (evaluation) {
      Object.assign(evaluation, {
        span: sentrySpan,
        mastraSpan: span,
        spanOutputProcessors: this._spanOutputProcessors,
        recordInputs: recordingOptions.recordInputs,
        recordOutputs: recordingOptions.recordOutputs,
      });
    }

    this._trackSpan(span.id, {
      span: sentrySpan,
      call,
      spanType: span.type,
      usage: {},
      recordingOptions,
      ancestorAgentName,
      evaluation,
    });
  }

  /** Track a started span, ending any Sentry span that would otherwise be dropped without `end()`. */
  private _trackSpan(id: string, tracked: TrackedSpan): void {
    // A duplicate `span_started` would otherwise overwrite the entry and leak its Sentry span.
    this._endTracked(id);

    // `LRUMap.set` evicts the oldest entry once the map is full, dropping that span without ending it.
    if (this._spans.size >= MAX_TRACKED_MASTRA_SPANS) {
      const oldestId = this._spans.keys()[0];
      if (oldestId !== undefined) {
        this._endTracked(oldestId);
      }
    }

    this._spans.set(id, tracked);
    // Let the `executeWithContext` channel subscriber find this Sentry span by Mastra span id.
    registerMastraSpan(id, tracked.span);
  }

  private _endTracked(id: string): void {
    const tracked = this._removeTracked(id);
    if (tracked) {
      this._endSpan(tracked, {});
    }
  }

  private _endSpan(tracked: TrackedSpan, result: GenAiSpanResult<MastraExportedSpan>, endTime?: SpanTimeInput): void {
    runGenAiSpanEnd(this._options, tracked.span, tracked.call, result);
    tracked.span.end(endTime);
  }

  /** Remove a tracked span and keep the id→span registry in lockstep. */
  private _removeTracked(id: string): TrackedSpan | undefined {
    unregisterMastraSpan(id);
    return this._spans.remove(id);
  }

  private _onSpanUpdated(span: MastraExportedSpan): void {
    const tracked = this._spans.get(span.id);
    if (tracked) {
      tracked.span.setAttributes(getSpanAttributes(span, tracked.recordingOptions, tracked.ancestorAgentName));
    }
  }

  private _onSpanEnded(span: MastraExportedSpan): void {
    const tracked = this._spans.get(span.id);
    if (!tracked) {
      DEBUG_BUILD && debug.warn(`[Mastra] no Sentry span open for ended span ${span.id} (${span.name})`);
      return;
    }

    const { span: sentrySpan, recordingOptions, ancestorAgentName } = tracked;
    sentrySpan.setAttributes(getSpanAttributes(span, recordingOptions, ancestorAgentName));
    sentrySpan.updateName(getSpanName(span));

    if (MODEL_SPAN_TYPES.has(span.type)) {
      this._rollUpToParentAgent(span);
    }

    if (span.errorInfo) {
      // Status only — capturing here would duplicate the app's own report with a worse stack.
      sentrySpan.setStatus({ code: SPAN_STATUS_ERROR, message: span.errorInfo.message });
    }

    const result = span.errorInfo ? { error: span.errorInfo } : { response: span };
    const { evaluation } = tracked;
    if (evaluation && !evaluation.settled) {
      // The integration adds the call's input and answers once `evaluate()` settles, then ends the span.
      const endTime = span.endTime ?? timestampInSeconds();
      evaluation.end = () => this._endSpan(tracked, result, endTime);
    } else {
      this._endSpan(tracked, result, span.endTime);
    }
    this._removeTracked(span.id);
  }

  /** Copy model/usage onto the parent agent so the AI Agents view shows totals. */
  private _rollUpToParentAgent(span: MastraExportedSpan): void {
    const parentId = this._resolveParentId(span.parentSpanId);
    const parent = parentId ? this._spans.get(parentId) : undefined;
    if (!parent || !AGENT_SPAN_TYPES.has(parent.spanType)) {
      return;
    }

    const attrs = span.attributes ?? {};
    const rolled = mergeUsageAttributes(parent.usage, getUsageAttributes(attrs.usage));
    parent.usage = rolled;
    const model = attrs.responseModel ?? attrs.model;
    if (model !== undefined) {
      rolled[GEN_AI_RESPONSE_MODEL] = model;
    }
    parent.span.setAttributes(rolled);
  }

  /** Name of the nearest open `agent_run` at or above `parentId`. */
  private _findAncestorAgentName(parentId: string | undefined): string | undefined {
    let current = parentId;
    for (let depth = 0; current && depth < MAX_PARENT_WALK_DEPTH; depth++) {
      const tracked = this._spans.get(current);
      if (!tracked) {
        return undefined;
      }
      if (tracked.spanType === 'agent_run') {
        return tracked.call.span.entityName ?? tracked.call.span.entityId;
      }
      current = this._resolveParentId(tracked.call.span.parentSpanId);
    }
    return undefined;
  }

  /** Nearest exported ancestor of a dropped span. */
  private _resolveParentId(parentSpanId: string | undefined): string | undefined {
    let current = parentSpanId;
    for (let depth = 0; current; depth++) {
      const parentOfSkipped = this._skipped.get(current);
      if (parentOfSkipped === undefined) {
        return current;
      }
      if (depth >= MAX_PARENT_WALK_DEPTH) {
        DEBUG_BUILD && debug.warn('[Mastra] gave up walking a parent chain that is too deep or cyclic');
        return undefined;
      }
      // Self-reference marks a dropped span with no parent; stop and fall back to the active span.
      current = parentOfSkipped === current ? undefined : parentOfSkipped;
    }
    return undefined;
  }
}
