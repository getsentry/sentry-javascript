import { SENTRY_STATUS_MESSAGE } from '@sentry/conventions/attributes';
import {
  createTransport,
  GLOBAL_OBJ,
  resolvedSyncPromise,
  setCurrentClient,
  spanToJSON,
  startInactiveSpan,
  startSpan,
} from '@sentry/core';
import { VercelEdgeClient } from '@sentry/vercel-edge';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  _resetErrorsInstrumented,
  registerEdgeSpanErrorInstrumentation,
} from '../../src/edge/spanErrorInstrumentation';

const edgeGlobal = GLOBAL_OBJ as typeof GLOBAL_OBJ & { addEventListener?: unknown };
const addEventListener = vi.fn();

function dispatch(type: 'error' | 'unhandledrejection'): void {
  for (const [eventType, listener] of addEventListener.mock.calls) {
    if (eventType === type) {
      listener();
    }
  }
}

describe('registerEdgeSpanErrorInstrumentation', () => {
  beforeEach(() => {
    _resetErrorsInstrumented();
    edgeGlobal.addEventListener = addEventListener;

    const client = new VercelEdgeClient({
      dsn: 'https://public@dsn.ingest.sentry.io/1337',
      tracesSampleRate: 1,
      integrations: [],
      stackParser: () => [],
      transport: () => createTransport({ recordDroppedEvent: () => undefined }, () => resolvedSyncPromise({})),
    });
    setCurrentClient(client);
    client.init();
  });

  afterEach(() => {
    delete edgeGlobal.addEventListener;
    addEventListener.mockReset();
  });

  it('listens for `error` and `unhandledrejection` events once', () => {
    registerEdgeSpanErrorInstrumentation();
    registerEdgeSpanErrorInstrumentation();

    expect(addEventListener).toHaveBeenCalledTimes(2);
    expect(addEventListener).toHaveBeenCalledWith('error', expect.any(Function));
    expect(addEventListener).toHaveBeenCalledWith('unhandledrejection', expect.any(Function));
  });

  it('does nothing when the runtime has no `addEventListener`', () => {
    delete edgeGlobal.addEventListener;

    expect(() => registerEdgeSpanErrorInstrumentation()).not.toThrow();
  });

  it('does not set a status on spans that are not active', () => {
    registerEdgeSpanErrorInstrumentation();
    const span = startInactiveSpan({ name: 'test' });

    dispatch('error');
    dispatch('unhandledrejection');

    expect(spanToJSON(span).status).toBe('ok');
    span.end();
  });

  it.each(['error', 'unhandledrejection'] as const)('sets the status of the active root span on %s', type => {
    registerEdgeSpanErrorInstrumentation();

    startSpan({ name: 'root' }, rootSpan => {
      startSpan({ name: 'child' }, () => {
        dispatch(type);
      });

      const { status, attributes } = spanToJSON(rootSpan);
      expect(status).toBe('error');
      expect(attributes?.[SENTRY_STATUS_MESSAGE]).toBe('internal_error');
    });
  });
});
