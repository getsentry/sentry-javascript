import { getGlobalScope } from '../currentScopes';
import type { Scope, ScopeData } from '../scope';
import { getDynamicSamplingContextFromSpan } from '../tracing/dynamicSamplingContext';
import type { Event } from '../types/event';
import type { Span } from '../types/span';
import { arrayify } from './array';
import { merge } from './merge';
import { getRootSpan, spanToStaticSpanJSON, spanToTraceContext } from './spanUtils';

/**
 * Applies data from the scope to the event and runs all event processors on it.
 */
export function applyScopeDataToEvent(event: Event, data: ScopeData): void {
  applyDataToEvent(event, data);

  // TODO(v12): Maybe drop support for non-array values. We have always handled them on `event.fingerprint`,
  // even if TS does not allow them, so we keep this for compatibility for now.
  const fingerprint = [...arrayify(event.fingerprint || []), ...data.fingerprint];
  event.fingerprint = fingerprint.length ? fingerprint : undefined;

  // Always a copy, because `data.breadcrumbs` can be the live list of a scope
  const breadcrumbs = [...(event.breadcrumbs || []), ...data.breadcrumbs];
  event.breadcrumbs = breadcrumbs.length ? breadcrumbs : undefined;

  event.sdkProcessingMetadata = { ...event.sdkProcessingMetadata, ...data.sdkProcessingMetadata };
}

/** Merge data of two scopes together. */
export function mergeScopeData(data: ScopeData, mergeData: ScopeData): void {
  data.extra = merge(data.extra, mergeData.extra, 1);
  data.tags = merge(data.tags, mergeData.tags, 1);
  data.attributes = merge(data.attributes, mergeData.attributes, 1);
  data.user = merge(data.user, mergeData.user, 1);
  data.contexts = merge(data.contexts, mergeData.contexts, 1);

  data.sdkProcessingMetadata = merge(data.sdkProcessingMetadata, mergeData.sdkProcessingMetadata, 2);
  data.level = mergeData.level || data.level;
  data.transactionName = mergeData.transactionName || data.transactionName;

  data.breadcrumbs = [...data.breadcrumbs, ...mergeData.breadcrumbs];
  data.fingerprint = mergeLists(data.fingerprint, mergeData.fingerprint);
  data.eventProcessors = mergeLists(data.eventProcessors, mergeData.eventProcessors);
  data.attachments = mergeLists(data.attachments, mergeData.attachments);

  data.propagationContext = mergeData.propagationContext;
}

function mergeLists<T>(list: T[], added: T[]): T[] {
  return !added.length ? list : list.length ? [...list, ...added] : added;
}

/**
 * Get the scope data for the current scope after merging with the
 * global scope and isolation scope.
 *
 * @param currentScope - The current scope.
 * @returns The scope data.
 */
export function getCombinedScopeData(isolationScope: Scope | undefined, currentScope: Scope | undefined): ScopeData {
  const scopeData = getGlobalScope().getScopeData();
  isolationScope && mergeScopeData(scopeData, isolationScope.getScopeData());
  currentScope && mergeScopeData(scopeData, currentScope.getScopeData());
  return scopeData;
}

function applyDataToEvent(event: Event, data: ScopeData): void {
  const { extra, tags, user, contexts, level, transactionName } = data;

  if (Object.keys(extra).length) {
    event.extra = { ...extra, ...event.extra };
  }

  if (Object.keys(tags).length) {
    event.tags = { ...tags, ...event.tags };
  }

  if (Object.keys(user).length) {
    event.user = { ...user, ...event.user };
  }

  if (Object.keys(contexts).length) {
    event.contexts = { ...contexts, ...event.contexts };
  }

  if (level) {
    event.level = level;
  }

  // transaction events get their `transaction` from the root span name
  if (transactionName && event.type !== 'transaction') {
    event.transaction = transactionName;
  }
}

/** Apply a given span to the event. */
export function applySpanToEvent(event: Event, span: Span): void {
  event.contexts = {
    trace: spanToTraceContext(span),
    ...event.contexts,
  };

  event.sdkProcessingMetadata = {
    dynamicSamplingContext: getDynamicSamplingContextFromSpan(span),
    ...event.sdkProcessingMetadata,
  };

  const rootSpan = getRootSpan(span);
  const transactionName = spanToStaticSpanJSON(rootSpan).description;
  if (transactionName && !event.transaction && event.type === 'transaction') {
    event.transaction = transactionName;
  }
}
