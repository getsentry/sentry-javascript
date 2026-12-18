import * as SentryCore from '@sentry/core';
import * as SentryCoreServer from '@sentry/core/server';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { captureNitroRequestError, captureNitroTaskError } from '../../../src/integrations/nitro/captureErrors';

function makeHTTPError(status: number, cause?: unknown): Error {
  return Object.assign(new Error('HTTP error', { cause }), { name: 'HTTPError', status });
}

function makeCapturedError(): Error {
  const error = new Error('Already captured');
  Object.defineProperty(error, '__sentry_captured__', { value: true });
  return error;
}

const REQUEST_MECHANISM = { handled: false, type: 'auto.function.nitro.captureErrorHook' };

describe('nitro error capture', () => {
  let captureExceptionSpy: MockInstance;
  let flushSpy: MockInstance;

  beforeEach(() => {
    captureExceptionSpy = vi.spyOn(SentryCore, 'captureException').mockImplementation(() => 'id');
    flushSpy = vi.spyOn(SentryCoreServer, 'flushIfServerless').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('captureNitroRequestError', () => {
    it('captures the error with the request method, path and tags', async () => {
      const error = new Error('Database unavailable');

      await captureNitroRequestError(error, {
        event: { req: { method: 'POST', url: 'https://api.example.com/users/42?include=profile' } },
        tags: ['request'],
      });

      expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
        captureContext: { contexts: { nitro: { method: 'POST', path: '/users/42', tags: ['request'] } } },
        mechanism: REQUEST_MECHANISM,
      });
    });

    it('captures the path of a relative request URL', async () => {
      const error = new Error('Database unavailable');

      await captureNitroRequestError(error, { event: { req: { method: 'GET', url: '/users/42?include=profile' } } });

      expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
        captureContext: { contexts: { nitro: { method: 'GET', path: '/users/42' } } },
        mechanism: REQUEST_MECHANISM,
      });
    });

    it('captures the error with an empty nitro context when no context is passed', async () => {
      const error = new Error('Database unavailable');

      await captureNitroRequestError(error);

      expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
        captureContext: { contexts: { nitro: {} } },
        mechanism: REQUEST_MECHANISM,
      });
    });

    it('flushes after capturing', async () => {
      await captureNitroRequestError(new Error('Database unavailable'));

      expect(flushSpy).toHaveBeenCalledTimes(1);
    });

    it.each([300, 302, 404, 499])('does not capture an HTTPError with status %i', async status => {
      await captureNitroRequestError(makeHTTPError(status));

      expect(captureExceptionSpy).not.toHaveBeenCalled();
    });

    it.each([299, 500, 503])('captures an HTTPError with status %i', async status => {
      const error = makeHTTPError(status);

      await captureNitroRequestError(error);

      expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
        captureContext: { contexts: { nitro: {} } },
        mechanism: REQUEST_MECHANISM,
      });
    });

    it('captures a 4xx HTTPError that h3 marks as unhandled', async () => {
      const error = Object.assign(makeHTTPError(401, new Error('Unauthorized')), { unhandled: true });

      await captureNitroRequestError(error);

      expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
        captureContext: { contexts: { nitro: {} } },
        mechanism: REQUEST_MECHANISM,
      });
    });

    it('does not capture an HTTPError whose cause was already captured', async () => {
      await captureNitroRequestError(makeHTTPError(500, makeCapturedError()));

      expect(captureExceptionSpy).not.toHaveBeenCalled();
    });

    it('captures an HTTPError without a valid status even when its cause was already captured', async () => {
      const error = Object.assign(new Error('HTTP error', { cause: makeCapturedError() }), { name: 'HTTPError' });

      await captureNitroRequestError(error);

      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
    });

    it('captures a non-HTTPError error with a 4xx status', async () => {
      const error = Object.assign(new Error('Not found'), { status: 404 });

      await captureNitroRequestError(error);

      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
    });

    describe('with `shouldHandleError` set on `nitroIntegration`', () => {
      function mockShouldHandleError(shouldHandleError: (error: unknown) => boolean): MockInstance {
        const shouldHandleErrorSpy = vi.fn(shouldHandleError);
        vi.spyOn(SentryCore, 'getClient').mockReturnValue({
          getIntegrationByName: (name: string) =>
            name === 'Nitro' ? { name, getShouldHandleError: () => shouldHandleErrorSpy } : undefined,
        } as unknown as SentryCore.Client);
        return shouldHandleErrorSpy;
      }

      it('does not capture an error the callback rejects', async () => {
        const shouldHandleError = mockShouldHandleError(() => false);
        const error = new Error('Database unavailable');
        const errorContext = { event: { req: { method: 'GET', url: 'https://api.example.com/users' } }, tags: [] };

        await captureNitroRequestError(error, errorContext);

        expect(shouldHandleError).toHaveBeenCalledWith(error, errorContext);
        expect(captureExceptionSpy).not.toHaveBeenCalled();
        expect(flushSpy).not.toHaveBeenCalled();
      });

      it('replaces the default filter, so it can capture a 4xx HTTPError', async () => {
        mockShouldHandleError(() => true);
        const error = makeHTTPError(404);

        await captureNitroRequestError(error);

        expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
          captureContext: { contexts: { nitro: {} } },
          mechanism: REQUEST_MECHANISM,
        });
      });

      it('passes an empty context when Nitro passes none', async () => {
        const shouldHandleError = mockShouldHandleError(() => true);
        const error = new Error('Database unavailable');

        await captureNitroRequestError(error);

        expect(shouldHandleError).toHaveBeenCalledWith(error, {});
      });

      it('does not capture any error when it is `false`', async () => {
        vi.spyOn(SentryCore, 'getClient').mockReturnValue({
          getIntegrationByName: (name: string) =>
            name === 'Nitro' ? { name, getShouldHandleError: () => false } : undefined,
        } as unknown as SentryCore.Client);

        await captureNitroRequestError(new Error('Database unavailable'));

        expect(captureExceptionSpy).not.toHaveBeenCalled();
        expect(flushSpy).not.toHaveBeenCalled();
      });

      it('still does not capture an HTTPError whose cause was already captured', async () => {
        mockShouldHandleError(() => true);

        await captureNitroRequestError(makeHTTPError(500, makeCapturedError()));

        expect(captureExceptionSpy).not.toHaveBeenCalled();
      });
    });

    it('captures a plain object shaped like an HTTPError', async () => {
      const error = { name: 'HTTPError', status: 404, message: 'Not found' };

      await captureNitroRequestError(error);

      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('captureNitroTaskError', () => {
    const TASK_MECHANISM = { handled: false, type: 'auto.function.nitro.task' };
    const task = { name: 'db:cleanup', payload: { scheduledTime: 1 }, context: {} };

    it('captures the error with the task name and flushes', async () => {
      const error = new Error('Task failed');

      await captureNitroTaskError(error, task);

      expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
        captureContext: { contexts: { nitro: { task: 'db:cleanup' } } },
        mechanism: TASK_MECHANISM,
      });
      expect(flushSpy).toHaveBeenCalledTimes(1);
    });

    it('captures an HTTPError with a 4xx status', async () => {
      await captureNitroTaskError(makeHTTPError(404), task);

      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
    });

    it('does not pass the error to `shouldHandleError`', async () => {
      const shouldHandleError = vi.fn(() => false);
      vi.spyOn(SentryCore, 'getClient').mockReturnValue({
        getIntegrationByName: (name: string) =>
          name === 'Nitro' ? { name, getShouldHandleError: () => shouldHandleError } : undefined,
      } as unknown as SentryCore.Client);

      await captureNitroTaskError(new Error('Task failed'), task);

      expect(shouldHandleError).not.toHaveBeenCalled();
      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
    });

    describe('with `shouldHandleTaskError` set on `nitroIntegration`', () => {
      function mockShouldHandleTaskError(shouldHandleTaskError: ((error: unknown) => boolean) | false): void {
        vi.spyOn(SentryCore, 'getClient').mockReturnValue({
          getIntegrationByName: (name: string) =>
            name === 'Nitro' ? { name, getShouldHandleTaskError: () => shouldHandleTaskError } : undefined,
        } as unknown as SentryCore.Client);
      }

      it('passes the error and the task event', async () => {
        const shouldHandleTaskError = vi.fn(() => true);
        mockShouldHandleTaskError(shouldHandleTaskError);
        const error = new Error('Task failed');

        await captureNitroTaskError(error, task);

        expect(shouldHandleTaskError).toHaveBeenCalledWith(error, task);
        expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
          captureContext: { contexts: { nitro: { task: 'db:cleanup' } } },
          mechanism: TASK_MECHANISM,
        });
      });

      it('does not capture an error the callback rejects', async () => {
        mockShouldHandleTaskError(() => false);

        await captureNitroTaskError(new Error('Task failed'), task);

        expect(captureExceptionSpy).not.toHaveBeenCalled();
        expect(flushSpy).not.toHaveBeenCalled();
      });

      it('captures the task error when the callback throws', async () => {
        mockShouldHandleTaskError(() => {
          throw new Error('Callback failed');
        });
        const error = new Error('Task failed');

        await expect(captureNitroTaskError(error, task)).resolves.toBeUndefined();

        expect(captureExceptionSpy).toHaveBeenCalledWith(error, {
          captureContext: { contexts: { nitro: { task: 'db:cleanup' } } },
          mechanism: TASK_MECHANISM,
        });
      });

      it('does not capture any task error when it is `false`', async () => {
        mockShouldHandleTaskError(false);

        await captureNitroTaskError(new Error('Task failed'), task);

        expect(captureExceptionSpy).not.toHaveBeenCalled();
        expect(flushSpy).not.toHaveBeenCalled();
      });
    });
  });
});
