import * as realDc from 'node:diagnostics_channel';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushDeferredChannelEvents } from '../src/orchestrion-deferred-channels';
import { getDeferredEvents } from '../src/orchestrion-deferred-queue';
import { tracingChannel } from '../src/orchestrion-diagnostics-channel';

const GLOBAL_SCOPE_ERROR_MESSAGE =
  'Disallowed operation called within global scope. Asynchronous I/O (ex: fetch() or connect()), setting a timeout, and generating random values are not allowed within global scope.';

let channelCounter = 0;
function uniqueName(): string {
  return `orchestrion:hono:test-${++channelCounter}`;
}

function realSubChannel(name: string, event: 'start' | 'end' | 'error'): realDc.Channel {
  return realDc.channel(`tracing:${name}:${event}`);
}

function throwOnPublish(ch: realDc.Channel, message = GLOBAL_SCOPE_ERROR_MESSAGE) {
  return vi.spyOn(ch, 'publish').mockImplementation(() => {
    throw new Error(message);
  });
}

describe('orchestrion-diagnostics-channel', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as { __SENTRY_ORCHESTRION__?: unknown }).__SENTRY_ORCHESTRION__;
  });

  describe('in a request', () => {
    it('returns the same facade for repeated calls with one name', () => {
      const name = uniqueName();

      expect(tracingChannel(name)).toBe(tracingChannel(name));
    });

    it.each(['start', 'end', 'asyncStart', 'asyncEnd', 'error'] as const)(
      'reports %s.hasSubscribers as a method that returns true with no subscribers',
      event => {
        const hasSubscribers = tracingChannel(uniqueName())[event].hasSubscribers as unknown as () => boolean;

        expect(hasSubscribers()).toBe(true);
      },
    );

    it('delivers publish to a subscriber of the real node channel', () => {
      const name = uniqueName();
      const onStart = vi.fn();
      realDc.subscribe(`tracing:${name}:start`, onStart);
      const ctx = { arguments: ['/users/42'] };

      tracingChannel(name).start.publish(ctx);

      expect(onStart).toHaveBeenCalledTimes(1);
      expect(onStart).toHaveBeenCalledWith(ctx, `tracing:${name}:start`);
    });

    it('returns the result of runStores and passes the rest arguments to fn', () => {
      const fn = vi.fn((method: string, path: string) => `${method} ${path}`);

      const result = tracingChannel(uniqueName()).start.runStores({}, fn, undefined, 'GET', '/users/42');

      expect(result).toBe('GET /users/42');
    });

    it('rethrows publish errors that are not the global-scope error', () => {
      const name = uniqueName();
      throwOnPublish(realSubChannel(name, 'start'), 'subscriber exploded');

      expect(() => tracingChannel(name).start.publish({})).toThrow('subscriber exploded');
      expect(getDeferredEvents()).toEqual([]);
    });

    it('rethrows runStores errors that are not the global-scope error', () => {
      const name = uniqueName();
      vi.spyOn(realSubChannel(name, 'start'), 'runStores').mockImplementation(() => {
        throw new Error('store failed');
      });

      expect(() => tracingChannel(name).start.runStores({}, () => 'instance')).toThrow('store failed');
    });
  });

  describe('at workerd global scope', () => {
    it('defers a publish when the real channel has no subscribers', () => {
      const name = uniqueName();
      throwOnPublish(realSubChannel(name, 'end'));
      const ctx = { arguments: [], result: { routes: [] } };

      tracingChannel(name).end.publish(ctx);

      expect(getDeferredEvents()).toHaveLength(1);
      expect(getDeferredEvents()[0]?.ctx).toBe(ctx);
      expect(getDeferredEvents()[0]?.hadError).toBe(false);
    });

    it('does not defer a publish when the real channel already has a subscriber', () => {
      const name = uniqueName();
      const endChannel = realSubChannel(name, 'end');
      realDc.subscribe(`tracing:${name}:end`, () => {});
      throwOnPublish(endChannel);

      tracingChannel(name).end.publish({ arguments: [] });

      expect(getDeferredEvents()).toEqual([]);
    });

    it('reads a method-shaped hasSubscribers like workerd exposes', () => {
      const name = uniqueName();
      const endChannel = realSubChannel(name, 'end');
      realDc.subscribe(`tracing:${name}:end`, () => {});
      Object.defineProperty(endChannel, 'hasSubscribers', { configurable: true, value: () => false });
      throwOnPublish(endChannel);

      tracingChannel(name).end.publish({ arguments: [] });

      delete (endChannel as { hasSubscribers?: unknown }).hasSubscribers;
      expect(getDeferredEvents()).toHaveLength(1);
    });

    it('defers one event per context when several sub-channels throw', () => {
      const name = uniqueName();
      throwOnPublish(realSubChannel(name, 'start'));
      throwOnPublish(realSubChannel(name, 'end'));
      const facade = tracingChannel(name);
      const ctx = { arguments: [] };

      facade.start.publish(ctx);
      facade.end.publish(ctx);

      expect(getDeferredEvents()).toHaveLength(1);
    });

    it('records hadError when the context carries an error', () => {
      const name = uniqueName();
      throwOnPublish(realSubChannel(name, 'end'));

      tracingChannel(name).end.publish({ arguments: [], error: new TypeError('bad route') });

      expect(getDeferredEvents()[0]?.hadError).toBe(true);
    });

    it('runs fn and returns its value when runStores throws the global-scope error', () => {
      const name = uniqueName();
      vi.spyOn(realSubChannel(name, 'start'), 'runStores').mockImplementation(() => {
        throw new Error(GLOBAL_SCOPE_ERROR_MESSAGE);
      });
      const instance = { routes: [] };

      const result = tracingChannel(name).start.runStores({}, () => instance);

      expect(result).toBe(instance);
    });

    it('delivers a deferred event to a subscriber that registers before the flush', () => {
      const name = uniqueName();
      const startSpy = throwOnPublish(realSubChannel(name, 'start'));
      const endSpy = throwOnPublish(realSubChannel(name, 'end'));
      const facade = tracingChannel(name);
      const ctx = { arguments: [], error: new TypeError('bad route') };
      facade.start.publish(ctx);
      facade.end.publish(ctx);
      startSpy.mockRestore();
      endSpy.mockRestore();
      const received: string[] = [];
      realDc.tracingChannel(name).subscribe({
        start: () => received.push('start'),
        end: () => received.push('end'),
        asyncStart: () => {},
        asyncEnd: () => {},
        error: () => received.push('error'),
      });

      flushDeferredChannelEvents();

      expect(received).toEqual(['start', 'error', 'end']);
    });
  });
});
