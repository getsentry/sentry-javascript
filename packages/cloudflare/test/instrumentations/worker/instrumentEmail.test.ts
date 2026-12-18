// Note: These tests run the handler in Node.js, which has some differences to the cloudflare workers runtime.
// Although this is not ideal, this is the best we can do until we have a better way to test cloudflare workers.

import type { ExecutionContext, ForwardableEmailMessage } from '@cloudflare/workers-types';
import type { Event } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import { beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { CloudflareClient } from '../../../src/client';
import {
  instrumentWorkerEntrypoint,
  type WorkerEntrypointConstructor,
} from '../../../src/instrumentations/instrumentWorkerEntrypoint';
import { withSentry } from '../../../src/withSentry';
import { resetSdk } from '../../testUtils';

const MOCK_ENV = {
  SENTRY_DSN: 'https://public@dsn.ingest.sentry.io/1337',
  SENTRY_RELEASE: '1.1.1',
};

const MOCK_ENV_WITHOUT_DSN = {
  SENTRY_RELEASE: '1.1.1',
};

function createMockExecutionContext(): ExecutionContext {
  return {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
  };
}

function createMockEmailMessage(): ForwardableEmailMessage {
  return {
    from: 'sender@example.com',
    to: 'recipient@example.com',
    raw: new ReadableStream(),
    rawSize: 1024,
    headers: new Headers(),
    setReject: vi.fn(),
    forward: vi.fn(),
    reply: vi.fn(),
  };
}

function addDelayedWaitUntil(context: ExecutionContext) {
  context.waitUntil(new Promise<void>(resolve => setTimeout(() => resolve())));
}

describe('instrumentEmail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSdk();
  });

  test('does not double-wrap when withSentry is called twice', async () => {
    const originalEmail = vi.fn();
    const handler = {
      email: originalEmail,
    } satisfies ExportedHandler<typeof MOCK_ENV>;

    const optionsCallback = vi.fn().mockReturnValue({ dsn: MOCK_ENV.SENTRY_DSN });

    const wrappedHandler1 = withSentry(optionsCallback, handler);
    const firstEmail = wrappedHandler1.email;

    const wrappedHandler2 = withSentry(optionsCallback, handler);
    const secondEmail = wrappedHandler2.email;

    expect(firstEmail).toBe(secondEmail);
  });

  test('executes options callback with env', async () => {
    const handler = {
      email(_message, _env, _context) {
        return;
      },
    } satisfies ExportedHandler<typeof MOCK_ENV>;

    const optionsCallback = vi.fn().mockReturnValue({});

    const wrappedHandler = withSentry(optionsCallback, handler);
    await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, createMockExecutionContext());

    expect(optionsCallback).toHaveBeenCalledTimes(1);
    expect(optionsCallback).toHaveBeenLastCalledWith(MOCK_ENV);
  });

  test('merges options from env and callback', async () => {
    const handler = {
      email(_message, _env, _context) {
        SentryCore.captureMessage('cloud_resource');
        return;
      },
    } satisfies ExportedHandler<typeof MOCK_ENV>;

    let sentryEvent: Event = {};
    const wrappedHandler = withSentry(
      env => ({
        dsn: env.SENTRY_DSN,
        beforeSend(event) {
          sentryEvent = event;
          return null;
        },
      }),
      handler,
    );
    await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, createMockExecutionContext());

    expect(sentryEvent.release).toBe('1.1.1');
  });

  test('callback options take precedence over env options', async () => {
    const handler = {
      email(_message, _env, _context) {
        SentryCore.captureMessage('cloud_resource');
        return;
      },
    } satisfies ExportedHandler<typeof MOCK_ENV>;

    let sentryEvent: Event = {};
    const wrappedHandler = withSentry(
      env => ({
        dsn: env.SENTRY_DSN,
        release: '2.0.0',
        beforeSend(event) {
          sentryEvent = event;
          return null;
        },
      }),
      handler,
    );
    await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, createMockExecutionContext());

    expect(sentryEvent.release).toEqual('2.0.0');
  });

  test('flushes the event after the handler is done using the cloudflare context.waitUntil', async () => {
    const handler = {
      email(_message, _env, _context) {
        return;
      },
    } satisfies ExportedHandler<typeof MOCK_ENV>;

    const context = createMockExecutionContext();
    const waitUntilSpy = vi.spyOn(context, 'waitUntil');
    const wrappedHandler = withSentry(env => ({ dsn: env.SENTRY_DSN }), handler);
    await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, context);

    expect(waitUntilSpy).toHaveBeenCalledTimes(1);
    expect(waitUntilSpy).toHaveBeenLastCalledWith(expect.any(Promise));
  });

  test('creates a cloudflare client and sets it on the handler', async () => {
    const initAndBindSpy = vi.spyOn(SentryCore, 'initAndBind');
    const handler = {
      email(_message, _env, _context) {
        return;
      },
    } satisfies ExportedHandler<typeof MOCK_ENV>;

    const wrappedHandler = withSentry(env => ({ dsn: env.SENTRY_DSN }), handler);
    await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, createMockExecutionContext());

    expect(initAndBindSpy).toHaveBeenCalledTimes(1);
    expect(initAndBindSpy).toHaveBeenLastCalledWith(CloudflareClient, expect.any(Object));
  });

  describe('scope instrumentation', () => {
    test('adds cloud resource context', async () => {
      const handler = {
        email(_message, _env, _context) {
          SentryCore.captureMessage('cloud_resource');
          return;
        },
      } satisfies ExportedHandler<typeof MOCK_ENV>;

      let sentryEvent: Event = {};
      const wrappedHandler = withSentry(
        env => ({
          dsn: env.SENTRY_DSN,
          beforeSend(event) {
            sentryEvent = event;
            return null;
          },
        }),
        handler,
      );
      await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, createMockExecutionContext());

      expect(sentryEvent.contexts?.cloud_resource).toEqual({ 'cloud.provider': 'cloudflare' });
    });
  });

  describe('error instrumentation', () => {
    test('captures errors thrown by the handler', async () => {
      const captureExceptionSpy = vi.spyOn(SentryCore, 'captureException');
      const error = new Error('test');

      expect(captureExceptionSpy).not.toHaveBeenCalled();

      const handler = {
        email(_message, _env, _context) {
          throw error;
        },
      } satisfies ExportedHandler<typeof MOCK_ENV>;

      const wrappedHandler = withSentry(env => ({ dsn: env.SENTRY_DSN }), handler);
      try {
        await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, createMockExecutionContext());
      } catch {
        // ignore
      }

      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
      expect(captureExceptionSpy).toHaveBeenLastCalledWith(error, {
        mechanism: { handled: false, type: 'auto.faas.cloudflare.email' },
      });
    });

    test('re-throws the error after capturing', async () => {
      const error = new Error('test');
      const handler = {
        email(_message, _env, _context) {
          throw error;
        },
      } satisfies ExportedHandler<typeof MOCK_ENV>;

      const wrappedHandler = withSentry(env => ({ dsn: env.SENTRY_DSN }), handler);

      let thrownError: Error | undefined;
      try {
        await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, createMockExecutionContext());
      } catch (e: any) {
        thrownError = e;
      }

      expect(thrownError).toBe(error);
    });

    test('captures errors thrown by the email method of a WorkerEntrypoint', async () => {
      const captureExceptionSpy = vi.spyOn(SentryCore, 'captureException');
      const error = new Error('test');
      const TestEntrypoint = class {
        email() {
          throw error;
        }
      };
      const instrumented = instrumentWorkerEntrypoint(
        () => ({ dsn: MOCK_ENV.SENTRY_DSN }),
        TestEntrypoint as unknown as WorkerEntrypointConstructor,
      );
      const entrypoint = Reflect.construct(instrumented, [createMockExecutionContext(), MOCK_ENV]);

      await expect(entrypoint.email(createMockEmailMessage())).rejects.toBe(error);

      expect(captureExceptionSpy).toHaveBeenCalledTimes(1);
      expect(captureExceptionSpy).toHaveBeenLastCalledWith(error, {
        mechanism: { handled: false, type: 'auto.faas.cloudflare.email' },
      });
    });
  });

  describe('tracing instrumentation', () => {
    test('creates a span that wraps email invocation', async () => {
      const handler = {
        email(_message, _env, _context) {
          return;
        },
      } satisfies ExportedHandler<typeof MOCK_ENV>;

      let sentryEvent: Event = {};
      const wrappedHandler = withSentry(
        env => ({
          dsn: env.SENTRY_DSN,
          tracesSampleRate: 1,
          traceLifecycle: 'static',
          beforeSendTransaction(event) {
            sentryEvent = event;
            return null;
          },
        }),
        handler,
      );

      const emailMessage = createMockEmailMessage();
      await wrappedHandler.email?.(emailMessage, MOCK_ENV, createMockExecutionContext());

      // The recipient is deliberately not carried over into a description: it is PII, and the span
      // name must stay low cardinality.
      expect(sentryEvent.transaction).toEqual('email');
      expect(sentryEvent.spans).toHaveLength(0);
      expect(sentryEvent.contexts?.trace).toEqual({
        data: {
          'sentry.origin': 'auto.faas.cloudflare.email',
          'sentry.op': 'function',
          'code.function.name': 'email',
          'faas.trigger': 'email',
          'sentry.sample_rate': 1,
          'sentry.segment.name.source': 'task',
        },
        op: 'function',
        origin: 'auto.faas.cloudflare.email',
        status: 'ok',
        span_id: expect.stringMatching(/[a-f0-9]{16}/),
        trace_id: expect.stringMatching(/[a-f0-9]{32}/),
      });
    });

    describe('with a Cloudflare trace', () => {
      const context = {
        ...createMockExecutionContext(),
        tracing: {
          getActiveSpan: () => ({
            isTraced: true,
            spanContext: () => ({
              traceId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
              spanId: 'b1c2d3e4f5a60718',
              traceFlags: 1,
            }),
          }),
        },
      } as unknown as ExecutionContext;

      test('continues the Cloudflare trace when tracing is not set up', async () => {
        let propagationContext: ReturnType<SentryCore.Scope['getPropagationContext']> | undefined;
        const handler = {
          email(_arg, _env, _context) {
            propagationContext = SentryCore.getCurrentScope().getPropagationContext();
          },
        } satisfies ExportedHandler<typeof MOCK_ENV>;

        const wrappedHandler = withSentry(env => ({ dsn: env.SENTRY_DSN }), handler);
        await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, context);

        expect(propagationContext?.traceId).toBe('a1b2c3d4e5f60718293a4b5c6d7e8f90');
        expect(propagationContext?.parentSpanId).toBe('b1c2d3e4f5a60718');
      });

      test('does not make the email span a child of the Cloudflare span when tracing is set up', async () => {
        let rootSpan: ReturnType<typeof SentryCore.spanToJSON> | undefined;
        const handler = {
          email(_arg, _env, _context) {
            rootSpan = SentryCore.spanToJSON(SentryCore.getRootSpan(SentryCore.getActiveSpan()!));
          },
        } satisfies ExportedHandler<typeof MOCK_ENV>;

        const wrappedHandler = withSentry(env => ({ dsn: env.SENTRY_DSN, tracesSampleRate: 1 }), handler);
        await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV, context);

        expect(rootSpan?.trace_id).not.toBe('a1b2c3d4e5f60718293a4b5c6d7e8f90');
        expect(rootSpan?.parent_span_id).toBeUndefined();
      });
    });
  });

  test('flush must be called when all waitUntil are done', async () => {
    const flush = vi.spyOn(SentryCore.Client.prototype, 'flush');
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const handler = {
      email(_controller, _env, _context) {
        addDelayedWaitUntil(_context);
        return;
      },
    } satisfies ExportedHandler<typeof MOCK_ENV_WITHOUT_DSN>;

    const wrappedHandler = withSentry(() => ({ cacheClient: false }), handler);
    const waits: Promise<unknown>[] = [];
    const waitUntil = vi.fn(promise => waits.push(promise));
    await wrappedHandler.email?.(createMockEmailMessage(), MOCK_ENV_WITHOUT_DSN, {
      waitUntil,
    } as unknown as ExecutionContext);
    expect(flush).not.toBeCalled();
    expect(waitUntil).toBeCalled();
    vi.advanceTimersToNextTimer().runAllTimers();
    await Promise.all(waits);
    expect(flush).toHaveBeenCalledOnce();
  });
});
