import { SENTRY_STATUS_MESSAGE } from '@sentry/conventions/attributes';
import type * as SentryCore from '@sentry/core';
import { setCurrentClient, spanToJSON, startInactiveSpan, startSpan } from '@sentry/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserClient } from '../../src/client';
import { _resetErrorsInstrumented, registerSpanErrorInstrumentation } from '../../src/tracing/spanErrorInstrumentation';
import { getDefaultBrowserClientOptions } from '../helper/browser-client-options';

const { addGlobalErrorInstrumentationHandler, addGlobalUnhandledRejectionInstrumentationHandler } = vi.hoisted(() => ({
  addGlobalErrorInstrumentationHandler: vi.fn(),
  addGlobalUnhandledRejectionInstrumentationHandler: vi.fn(),
}));

vi.mock('@sentry/core', async importOriginal => ({
  ...(await importOriginal<typeof SentryCore>()),
  addGlobalErrorInstrumentationHandler,
  addGlobalUnhandledRejectionInstrumentationHandler,
}));

function triggerError(): void {
  addGlobalErrorInstrumentationHandler.mock.lastCall?.[0]({ msg: 'boom' });
}

function triggerUnhandledRejection(): void {
  addGlobalUnhandledRejectionInstrumentationHandler.mock.lastCall?.[0]({});
}

describe('registerSpanErrorInstrumentation', () => {
  beforeEach(() => {
    addGlobalErrorInstrumentationHandler.mockClear();
    addGlobalUnhandledRejectionInstrumentationHandler.mockClear();
    _resetErrorsInstrumented();

    const client = new BrowserClient(getDefaultBrowserClientOptions({ tracesSampleRate: 1 }));
    setCurrentClient(client);
    client.init();
  });

  it('registers the global error and unhandled rejection handlers once', () => {
    registerSpanErrorInstrumentation();
    registerSpanErrorInstrumentation();

    expect(addGlobalErrorInstrumentationHandler).toHaveBeenCalledTimes(1);
    expect(addGlobalUnhandledRejectionInstrumentationHandler).toHaveBeenCalledTimes(1);
  });

  it('does not set a status on spans that are not active', () => {
    registerSpanErrorInstrumentation();
    const span = startInactiveSpan({ name: 'test' });

    triggerError();
    triggerUnhandledRejection();

    expect(spanToJSON(span).status).toBe('ok');
    span.end();
  });

  it.each([
    ['error', triggerError],
    ['unhandledrejection', triggerUnhandledRejection],
  ])('sets the status of the active root span on %s', (_, trigger) => {
    registerSpanErrorInstrumentation();

    startSpan({ name: 'root' }, rootSpan => {
      startSpan({ name: 'child' }, () => {
        trigger();
      });

      const { status, attributes } = spanToJSON(rootSpan);
      expect(status).toBe('error');
      expect(attributes?.[SENTRY_STATUS_MESSAGE]).toBe('internal_error');
    });
  });
});
