/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

async function loadGlobalHandlers() {
  vi.resetModules();
  return import('../../src/instrument/globalHandlers');
}

describe('global error and unhandled rejection handlers', () => {
  let globalHandlers: Awaited<ReturnType<typeof loadGlobalHandlers>>;

  beforeEach(async () => {
    globalHandlers = await loadGlobalHandlers();
  });

  it('calls error handlers for dispatched `error` events', () => {
    const handler = vi.fn();
    globalHandlers.addGlobalErrorHandler(handler);
    const error = new Error('boom');

    window.dispatchEvent(
      new ErrorEvent('error', { message: 'Uncaught Error: boom', filename: 'file.js', lineno: 1, colno: 2, error }),
    );

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith({ msg: 'Uncaught Error: boom', url: 'file.js', line: 1, column: 2, error });
  });

  it('keeps calling error handlers when `window.onerror` is overwritten', () => {
    const handler = vi.fn();
    globalHandlers.addGlobalErrorHandler(handler);
    window.onerror = vi.fn();

    window.dispatchEvent(new ErrorEvent('error', { message: 'boom' }));

    expect(handler).toHaveBeenCalledTimes(1);
    window.onerror = null;
  });

  it('passes `error` events that are not an `ErrorEvent` as the message', () => {
    const handler = vi.fn();
    globalHandlers.addGlobalErrorHandler(handler);
    const event = new Event('error');

    window.dispatchEvent(event);

    expect(handler).toHaveBeenCalledWith({ msg: event });
  });

  it('calls unhandled rejection handlers with the dispatched event', () => {
    const handler = vi.fn();
    globalHandlers.addGlobalUnhandledRejectionHandler(handler);
    const event = new Event('unhandledrejection');

    window.dispatchEvent(event);

    expect(handler).toHaveBeenCalledWith(event);
  });

  it('keeps calling the other handlers when a handler throws', () => {
    const throwingHandler = vi.fn(() => {
      throw new Error('handler error');
    });
    const handler = vi.fn();
    globalHandlers.addGlobalErrorHandler(throwingHandler);
    globalHandlers.addGlobalErrorHandler(handler);

    globalHandlers.triggerGlobalErrorHandlers(new ErrorEvent('error', { message: 'boom' }));

    expect(throwingHandler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('replays buffered events through the trigger functions', () => {
    const errorHandler = vi.fn();
    const rejectionHandler = vi.fn();
    globalHandlers.addGlobalErrorHandler(errorHandler);
    globalHandlers.addGlobalUnhandledRejectionHandler(rejectionHandler);
    const rejectionEvent = new Event('unhandledrejection');

    globalHandlers.triggerGlobalErrorHandlers(new ErrorEvent('error', { message: 'buffered' }));
    globalHandlers.triggerGlobalUnhandledRejectionHandlers(rejectionEvent);

    expect(errorHandler).toHaveBeenCalledWith(expect.objectContaining({ msg: 'buffered' }));
    expect(rejectionHandler).toHaveBeenCalledWith(rejectionEvent);
  });
});
