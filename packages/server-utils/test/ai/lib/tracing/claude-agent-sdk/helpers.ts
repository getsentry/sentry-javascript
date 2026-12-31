import type { Event, Span } from '@sentry/core';
import { getMainCarrier, setCurrentClient, spanToStaticSpanJSON } from '@sentry/core';
import {
  createRun,
  finishRun,
  markInterrupted,
  observeHook,
  observeMessage,
} from '../../../../../src/ai/claude-agent-sdk/run';
import type { ClaudeAgentRunOptions } from '../../../../../src/ai/claude-agent-sdk/state';
import type { ClaudeAgentSdkQueryOptions } from '../../../../../src/ai/claude-agent-sdk/types';
import { getDefaultTestClientOptions, TestClient } from '../../../../mocks/client';

/** What a run sees, with `t` in ms since `query()`. */
export type RunEvent =
  | { t: number; kind: 'hook'; input: Record<string, unknown> }
  | { t: number; kind: 'message'; message: Record<string, unknown> }
  | { t: number; kind: 'interrupt' }
  | { t: number; kind: 'error'; error: string };

export function setUpClient(): { spans: Span[]; events: Event[]; client: TestClient } {
  getMainCarrier().__SENTRY__ = undefined;
  const client = new TestClient(
    getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate: 1 }),
  );
  setCurrentClient(client);
  client.init();
  const spans: Span[] = [];
  const events: Event[] = [];
  client.on('spanEnd', span => spans.push(span));
  TestClient.sendEventCalled = event => events.push(event);
  return { spans, events, client };
}

export function tearDownClient(): void {
  TestClient.sendEventCalled = undefined;
  getMainCarrier().__SENTRY__ = undefined;
}

/** The events' clock starts here, in seconds. */
const BASE = 1000;

/**
 * Feeds events to a run the way the integration would: hooks as Claude Code sends them, messages as the
 * app reads them, on the events' clock. `messageLagMs` delays every message, like an app that is slow to
 * read them while hooks stay live.
 */
export function replay(
  events: RunEvent[],
  {
    options = {},
    queryOptions = {},
    messageLagMs = 0,
    onEventsDone,
  }: {
    options?: ClaudeAgentRunOptions;
    queryOptions?: ClaudeAgentSdkQueryOptions;
    messageLagMs?: number;
    /** Called before the query ends. */
    onEventsDone?: () => void;
  } = {},
): void {
  let now = BASE;
  const run = createRun(options, { prompt: 'Do the thing.', options: queryOptions }, () => now);
  const ordered = events
    .map(event => (event.kind === 'hook' ? event : { ...event, t: event.t + messageLagMs }))
    .sort((a, b) => a.t - b.t);
  for (const event of ordered) {
    now = BASE + event.t / 1000;
    switch (event.kind) {
      case 'hook':
        observeHook(run, event.input);
        break;
      case 'message':
        observeMessage(run, event.message);
        break;
      case 'interrupt':
        markInterrupted(run);
        break;
      case 'error':
        finishRun(run, new Error(event.error));
        break;
    }
  }
  onEventsDone?.();
  finishRun(run);
}

export interface SpanNode {
  name: string;
  parent: string | undefined;
  status: string | undefined;
  /** ms on the events' clock. */
  start: number;
  end: number;
}

type SpanJson = ReturnType<typeof spanToStaticSpanJSON>;

/** The ended spans as `name`, parent `name`, status and times, in start order. */
export function spanTree(spans: Span[]): SpanNode[] {
  const json = spans.map(span => spanToStaticSpanJSON(span));
  const byId = new Map(json.map(span => [span.span_id, span]));
  return json
    .map(span => ({
      name: span.description ?? '',
      parent: span.parent_span_id ? byId.get(span.parent_span_id)?.description : undefined,
      status: span.status,
      start: toEventMs(span.start_timestamp),
      end: toEventMs(span.timestamp ?? 0),
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end || a.name.localeCompare(b.name));
}

/** The data of the one span for which `match` holds. Throws unless exactly one matches. */
export function onlySpan(spans: Span[], match: (span: SpanJson) => boolean): SpanJson {
  const matches = spans.map(span => spanToStaticSpanJSON(span)).filter(match);
  if (matches.length !== 1) {
    throw new Error(`Expected exactly one matching span, found ${matches.length}`);
  }
  return matches[0] as SpanJson;
}

function toEventMs(seconds: number): number {
  return Math.round((seconds - BASE) * 10000) / 10;
}
