/**
 * @vitest-environment jsdom
 */

import { SENTRY_STATUS_MESSAGE } from '@sentry/conventions/attributes';
import { setCurrentClient, spanToJSON, startInactiveSpan, startSpan } from '@sentry/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { BrowserClient } from '../../src/client';
import { registerSpanErrorInstrumentation } from '../../src/tracing/spanErrorInstrumentation';
import { getDefaultBrowserClientOptions } from '../helper/browser-client-options';

function dispatchError(): void {
  window.dispatchEvent(new ErrorEvent('error', { message: 'boom', error: new Error('boom') }));
}

function dispatchUnhandledRejection(): void {
  window.dispatchEvent(new Event('unhandledrejection'));
}

describe('registerSpanErrorInstrumentation', () => {
  beforeAll(() => {
    const client = new BrowserClient(getDefaultBrowserClientOptions({ tracesSampleRate: 1 }));
    setCurrentClient(client);
    client.init();

    registerSpanErrorInstrumentation();
  });

  it('does not set a status on spans that are not active', () => {
    const span = startInactiveSpan({ name: 'test' });

    dispatchError();
    dispatchUnhandledRejection();

    expect(spanToJSON(span).status).toBe('ok');
    span.end();
  });

  it.each([
    ['error', dispatchError],
    ['unhandledrejection', dispatchUnhandledRejection],
  ])('sets the status of the active root span on %s', (_, dispatch) => {
    startSpan({ name: 'root' }, rootSpan => {
      startSpan({ name: 'child' }, () => {
        dispatch();
      });

      const { status, attributes } = spanToJSON(rootSpan);
      expect(status).toBe('error');
      expect(attributes?.[SENTRY_STATUS_MESSAGE]).toBe('internal_error');
    });
  });
});
