import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GLOBAL_OBJ } from '../../../src/utils/worldwide';

function makeErrorEvent(init: Record<string, unknown>): object {
  return { [Symbol.toStringTag]: 'ErrorEvent', ...init };
}

async function loadModules() {
  vi.resetModules();
  return {
    globalErrorModule: await import('../../../src/instrument/globalError'),
    globalUnhandledRejectionModule: await import('../../../src/instrument/globalUnhandledRejection'),
  };
}

describe('global error and unhandled rejection instrumentation', () => {
  const addEventListener = vi.fn();
  let modules: Awaited<ReturnType<typeof loadModules>>;

  beforeEach(async () => {
    modules = await loadModules();
    (GLOBAL_OBJ as unknown as { addEventListener: unknown }).addEventListener = addEventListener;
  });

  afterEach(() => {
    delete (GLOBAL_OBJ as unknown as { addEventListener?: unknown }).addEventListener;
    GLOBAL_OBJ.onerror = undefined;
    GLOBAL_OBJ.onunhandledrejection = undefined;
    addEventListener.mockReset();
  });

  it('listens for `error` events instead of setting `onerror`', () => {
    const userOnError = vi.fn();
    GLOBAL_OBJ.onerror = userOnError;

    modules.globalErrorModule.addGlobalErrorInstrumentationHandler(vi.fn());

    expect(addEventListener).toHaveBeenCalledWith('error', modules.globalErrorModule.triggerGlobalErrorHandlers);
    expect(GLOBAL_OBJ.onerror).toBe(userOnError);
  });

  it('listens for `unhandledrejection` events instead of setting `onunhandledrejection`', () => {
    modules.globalUnhandledRejectionModule.addGlobalUnhandledRejectionInstrumentationHandler(vi.fn());

    expect(addEventListener).toHaveBeenCalledWith(
      'unhandledrejection',
      modules.globalUnhandledRejectionModule.triggerGlobalUnhandledRejectionHandlers,
    );
    expect(GLOBAL_OBJ.onunhandledrejection).toBeUndefined();
  });

  it('does nothing when the global object has no `addEventListener`', () => {
    delete (GLOBAL_OBJ as unknown as { addEventListener?: unknown }).addEventListener;

    expect(() => modules.globalErrorModule.addGlobalErrorInstrumentationHandler(vi.fn())).not.toThrow();
    expect(() =>
      modules.globalUnhandledRejectionModule.addGlobalUnhandledRejectionInstrumentationHandler(vi.fn()),
    ).not.toThrow();
  });

  describe('triggerGlobalErrorHandlers', () => {
    it('maps an `ErrorEvent` to the handler data', () => {
      const handler = vi.fn();
      modules.globalErrorModule.addGlobalErrorInstrumentationHandler(handler);
      const error = new Error('boom');

      modules.globalErrorModule.triggerGlobalErrorHandlers(
        makeErrorEvent({ message: 'Uncaught Error: boom', filename: 'file.js', lineno: 1, colno: 2, error }),
      );

      expect(handler).toHaveBeenCalledWith({
        msg: 'Uncaught Error: boom',
        url: 'file.js',
        line: 1,
        column: 2,
        error,
      });
    });

    it('passes other events as the message, like `onerror` does', () => {
      const handler = vi.fn();
      modules.globalErrorModule.addGlobalErrorInstrumentationHandler(handler);
      const event = { type: 'error' };

      modules.globalErrorModule.triggerGlobalErrorHandlers(event);

      expect(handler).toHaveBeenCalledWith({ msg: event });
    });
  });

  describe('triggerGlobalUnhandledRejectionHandlers', () => {
    it('passes the event to the handlers', () => {
      const handler = vi.fn();
      modules.globalUnhandledRejectionModule.addGlobalUnhandledRejectionInstrumentationHandler(handler);
      const event = { reason: 'nope' };

      modules.globalUnhandledRejectionModule.triggerGlobalUnhandledRejectionHandlers(event);

      expect(handler).toHaveBeenCalledWith(event);
    });
  });
});
