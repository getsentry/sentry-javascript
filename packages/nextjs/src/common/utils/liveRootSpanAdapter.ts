import { SENTRY_SEGMENT_NAME_SOURCE, SENTRY_OP } from '@sentry/conventions/attributes';
import type { Span, SpanAttributeValue, StreamedSpanJSON, TransactionSource } from '@sentry/core';
import { spanToJSON } from '@sentry/core';

export interface MutableRootSpan {
  /** The returned attributes can be a copy. Write with `setAttribute`, and call this again to see later writes. */
  getAttributes(): Readonly<StreamedSpanJSON['attributes']>;
  setAttribute(key: string, value: SpanAttributeValue | undefined): void;
  getName(): string | undefined;
  setName(name: string): void;
  setOp(op: string): void;
}

/**
 * Adapts a live `Span` to the `MutableRootSpan` shape the root-span enhancers operate on.
 *
 * The enhancers run in a `spanEnd` hook (before the span is serialized/frozen), so their writes flow
 * into both the legacy transaction event and the streamed span JSON without a separate code path.
 *
 * `setName` is deliberately not `span.updateName()`: `updateName` stamps `sentry.source: 'custom'` as a
 * side effect, which would clobber the source the enhancers set (or a `route`/`url` source hoisted at
 * span start). We preserve the current source across the rename so only explicit source writes take effect.
 */
export function createLiveRootSpanAdapter(span: Span): MutableRootSpan {
  return {
    getAttributes: () => spanToJSON(span).attributes,
    setAttribute: (key, value) => {
      span.setAttribute(key, value);
    },
    getName: () => spanToJSON(span).name,
    setName: (name: string) => {
      const source = spanToJSON(span).attributes[SENTRY_SEGMENT_NAME_SOURCE] as TransactionSource | undefined;
      span.updateName(name);
      span.setAttribute(SENTRY_SEGMENT_NAME_SOURCE, source);
    },
    setOp: (op: string) => {
      span.setAttribute(SENTRY_OP, op);
    },
  };
}
