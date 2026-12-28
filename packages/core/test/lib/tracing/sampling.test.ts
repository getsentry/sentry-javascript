import { describe, expect, it, vi } from 'vitest';
import { setCurrentClient, startInactiveSpan, startSpan, withScope } from '../../../src';
import { sampleSpan, willSampleOutSpan } from '../../../src/tracing/sampling';
import * as debugLoggerModule from '../../../src/utils/debug-logger';
import { spanIsSampled } from '../../../src/utils/spanUtils';
import { getDefaultTestClientOptions, TestClient } from '../../mocks/client';

describe('sampleSpan', () => {
  describe('when `tracesSampler` throws', () => {
    const exception = new Error('tracesSampler failed');
    const tracesSampler = vi.fn(() => {
      throw exception;
    });
    const expectedMessage =
      'The `tracesSampler` callback threw an error, falling back to the parent sampling decision or `tracesSampleRate`:';

    it('inherits the parent sampling decision', () => {
      const debugErrorSpy = vi.spyOn(debugLoggerModule.debug, 'error');

      expect(sampleSpan({ tracesSampler }, { name: 'test', attributes: {}, parentSampled: true }, 0.5)).toEqual([
        true,
        1,
        undefined,
      ]);
      expect(sampleSpan({ tracesSampler }, { name: 'test', attributes: {}, parentSampled: false }, 0.5)).toEqual([
        false,
        0,
        undefined,
      ]);
      expect(debugErrorSpy).toHaveBeenCalledWith(expectedMessage, exception);
    });

    it('falls back to `tracesSampleRate` without a parent decision', () => {
      const debugErrorSpy = vi.spyOn(debugLoggerModule.debug, 'error');

      expect(sampleSpan({ tracesSampler, tracesSampleRate: 0.6 }, { name: 'test', attributes: {} }, 0.5)).toEqual([
        true,
        0.6,
        true,
      ]);
      expect(debugErrorSpy).toHaveBeenCalledWith(expectedMessage, exception);
    });

    it('does not sample and reports a `callback_error` drop when there is nothing to fall back to', () => {
      const debugErrorSpy = vi.spyOn(debugLoggerModule.debug, 'error');
      const debugWarnSpy = vi.spyOn(debugLoggerModule.debug, 'warn');

      expect(sampleSpan({ tracesSampler }, { name: 'test', attributes: {} }, 0.5)).toEqual([
        false,
        undefined,
        undefined,
        'callback_error',
      ]);
      expect(debugErrorSpy).toHaveBeenCalledWith(expectedMessage, exception);
      expect(debugWarnSpy).not.toHaveBeenCalled();
    });
  });
});

describe('willSampleOutSpan', () => {
  function initClient(options: Parameters<typeof getDefaultTestClientOptions>[0]): TestClient {
    const client = new TestClient(getDefaultTestClientOptions(options));
    setCurrentClient(client);
    client.init();
    return client;
  }

  // An attribute that is skipped on a sampled span is lost, so both decisions have to match.
  it.each([
    { tracesSampleRate: 0, parentSampled: undefined, sampleRand: 0 },
    { tracesSampleRate: 0, parentSampled: true, sampleRand: 0.9 },
    { tracesSampleRate: 0.5, parentSampled: undefined, sampleRand: 0.49 },
    { tracesSampleRate: 0.5, parentSampled: undefined, sampleRand: 0.5 },
    { tracesSampleRate: 1, parentSampled: undefined, sampleRand: 0.9 },
    { tracesSampleRate: 1, parentSampled: false, sampleRand: 0 },
    { tracesSampleRate: 2, parentSampled: undefined, sampleRand: 0 },
    { tracesSampleRate: undefined, parentSampled: true, sampleRand: 0 },
  ])('matches the decision of the span for %o', ({ tracesSampleRate, parentSampled, sampleRand }) => {
    initClient({ tracesSampleRate });

    withScope(scope => {
      scope.setPropagationContext({ ...scope.getPropagationContext(), sampled: parentSampled, sampleRand });

      expect(willSampleOutSpan()).toBe(!spanIsSampled(startInactiveSpan({ name: 'root' })));
    });
  });

  it.each([0, 1])('follows the active span with `tracesSampleRate: %s`', tracesSampleRate => {
    initClient({ tracesSampleRate });

    startSpan({ name: 'parent' }, parent => {
      expect(willSampleOutSpan()).toBe(!spanIsSampled(parent));
    });
  });

  it('is `false` when the decision can depend on the attributes', () => {
    initClient({ tracesSampler: () => 0 });
    expect(willSampleOutSpan()).toBe(false);

    initClient({ tracesSampleRate: 0, ignoreSpans: ['health'] });
    expect(willSampleOutSpan()).toBe(false);

    const client = initClient({ tracesSampleRate: 0 });
    const unsubscribe = client.on('beforeSampling', () => {});
    expect(willSampleOutSpan()).toBe(false);

    unsubscribe();
    expect(willSampleOutSpan()).toBe(true);
  });
});
