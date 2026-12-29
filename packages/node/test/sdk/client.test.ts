import { AsyncLocalStorage } from 'node:async_hooks';
import { ProxyTracer } from '@opentelemetry/api';
import type { Event, EventHint, Log } from '@sentry/core';
import {
  createTransport,
  getAsyncContextStrategy,
  getClient,
  getMainCarrier,
  resolvedSyncPromise,
  Scope,
  SDK_VERSION,
  startSpan,
} from '@sentry/core';
import type { SentryTracerProvider } from '@sentry/opentelemetry';
import { setOpenTelemetryContextAsyncContextStrategy } from '@sentry/opentelemetry';
import * as SentryOpentelemetry from '@sentry/opentelemetry';
import * as SentryServerUtils from '@sentry/server-utils';
import * as os from 'os';
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest';
import { NodeClient } from '../../src';
import { getDefaultNodeClientOptions } from '../helpers/getDefaultNodeClientOptions';
import { cleanupOtel, mockSdkInit } from '../helpers/mockSdkInit';

describe('NodeClient', () => {
  beforeEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
    setOpenTelemetryContextAsyncContextStrategy();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupOtel();
  });

  describe('init', () => {
    beforeEach(() => {
      // Undo the OTel strategy the outer `beforeEach` installs, so each test observes what `init()`
      // does in a fresh process (the ALS installer would otherwise reuse the OTel manager's storage).
      getMainCarrier().__SENTRY__ = undefined;
      cleanupOtel();
    });

    it('installs the AsyncLocalStorage context strategy by default', () => {
      const alsStrategySpy = vi.spyOn(SentryServerUtils, 'setAsyncLocalStorageAsyncContextStrategy');
      const otelStrategySpy = vi.spyOn(SentryOpentelemetry, 'setOpenTelemetryContextAsyncContextStrategy');

      const client = new NodeClient(getDefaultNodeClientOptions());

      expect(alsStrategySpy).not.toHaveBeenCalled();
      expect(otelStrategySpy).not.toHaveBeenCalled();

      client.init();

      expect(alsStrategySpy).toHaveBeenCalledTimes(1);
      expect(otelStrategySpy).not.toHaveBeenCalled();
      expect(client.asyncLocalStorageLookup?.asyncLocalStorage).toBeInstanceOf(AsyncLocalStorage);
      expect(client.asyncLocalStorageLookup?.contextSymbol).toBeUndefined();
      // The lookup points at the same ALS the installed strategy hands to channel-based integrations
      expect(getAsyncContextStrategy(getMainCarrier()).getTracingChannelBinding?.()?.asyncLocalStorage).toBe(
        client.asyncLocalStorageLookup?.asyncLocalStorage,
      );
    });

    it('installs the OpenTelemetry context strategy with `enableOpenTelemetrySetup`', () => {
      const alsStrategySpy = vi.spyOn(SentryServerUtils, 'setAsyncLocalStorageAsyncContextStrategy');
      const otelStrategySpy = vi.spyOn(SentryOpentelemetry, 'setOpenTelemetryContextAsyncContextStrategy');

      const client = new NodeClient(getDefaultNodeClientOptions({ enableOpenTelemetrySetup: true }));
      client.init();

      expect(otelStrategySpy).toHaveBeenCalledTimes(1);
      expect(alsStrategySpy).not.toHaveBeenCalled();
      expect(client.asyncLocalStorageLookup?.asyncLocalStorage).toBeInstanceOf(AsyncLocalStorage);
      expect(client.asyncLocalStorageLookup?.contextSymbol).toBeDefined();
    });
  });

  it('sets correct metadata', () => {
    const options = getDefaultNodeClientOptions();
    const client = new NodeClient(options);

    expect(client.getOptions()).toEqual({
      attachStacktrace: true,
      dsn: expect.any(String),
      integrations: [],
      transport: options.transport,
      traceLifecycle: 'static',
      transportOptions: {
        headers: {
          'user-agent': `sentry.javascript.node/${SDK_VERSION}`,
        },
      },
      stackParser: options.stackParser,
      _metadata: {
        sdk: {
          name: 'sentry.javascript.node',
          packages: [
            {
              name: 'npm:@sentry/node',
              version: SDK_VERSION,
            },
          ],
          version: SDK_VERSION,
        },
      },
      platform: 'node',
      runtime: { name: 'node', version: expect.any(String) },
      serverName: expect.any(String),
      tracesSampleRate: 1,
    });
  });

  it('exposes a tracer', () => {
    const client = new NodeClient(getDefaultNodeClientOptions());

    const tracer = client.tracer;
    expect(tracer).toBeDefined();
    expect(tracer).toBeInstanceOf(ProxyTracer);

    // Ensure we always get the same tracer instance
    const tracer2 = client.tracer;

    expect(tracer2).toBe(tracer);
  });

  describe('_prepareEvent', () => {
    const currentScope = new Scope();
    const isolationScope = new Scope();

    test('adds platform to event', () => {
      const options = getDefaultNodeClientOptions({});
      const client = new NodeClient(options);

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.platform).toEqual('node');
    });

    test('adds runtime context to event', () => {
      const options = getDefaultNodeClientOptions({});
      const client = new NodeClient(options);

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.contexts?.runtime).toEqual({
        name: 'node',
        version: process.version,
      });
    });

    test('uses custom runtime when provided in options', () => {
      const options = getDefaultNodeClientOptions({ runtime: { name: 'cloudflare' } });
      const client = new NodeClient(options);

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.contexts?.runtime).toEqual({
        name: 'cloudflare',
      });
    });

    test('adds server name to event when value passed in options', () => {
      const options = getDefaultNodeClientOptions({ serverName: 'foo' });
      const client = new NodeClient(options);

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.server_name).toEqual('foo');
    });

    test('adds server name to event when value given in env', () => {
      const options = getDefaultNodeClientOptions({});
      process.env.SENTRY_NAME = 'foo';
      const client = new NodeClient(options);

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.server_name).toEqual('foo');

      delete process.env.SENTRY_NAME;
    });

    test('adds hostname as event server name when no value given', () => {
      const options = getDefaultNodeClientOptions({});
      const client = new NodeClient(options);

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.server_name).toEqual(os.hostname());
    });

    test.each([
      { name: 'dataCollection.hostName is false', options: { dataCollection: { hostName: false } } },
      { name: 'the deprecated includeServerName is false', options: { includeServerName: false } },
    ])('does not add hostname when $name', ({ options }) => {
      const client = new NodeClient(getDefaultNodeClientOptions(options));

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.server_name).toBeUndefined();
    });

    test('adds hostname when dataCollection.hostName overrides the deprecated includeServerName', () => {
      const options = getDefaultNodeClientOptions({ dataCollection: { hostName: true }, includeServerName: false });
      const client = new NodeClient(options);

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.server_name).toEqual(os.hostname());
    });

    test.each([
      { name: 'dataCollection.hostName is false', options: { dataCollection: { hostName: false } } },
      { name: 'the deprecated includeServerName is false', options: { includeServerName: false } },
    ])('adds the serverName option when $name', ({ options }) => {
      const client = new NodeClient(getDefaultNodeClientOptions({ ...options, serverName: 'api-eu-west-1' }));

      const event: Event = {};
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.server_name).toEqual('api-eu-west-1');
    });

    test("doesn't clobber existing runtime data", () => {
      const options = getDefaultNodeClientOptions({ serverName: 'bar' });
      const client = new NodeClient(options);

      const event: Event = { contexts: { runtime: { name: 'foo', version: '1.2.3' } } };
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.contexts?.runtime).toEqual({ name: 'foo', version: '1.2.3' });
      expect(event.contexts?.runtime).not.toEqual({ name: 'node', version: process.version });
    });

    test("doesn't clobber existing server name", () => {
      const options = getDefaultNodeClientOptions({ serverName: 'bar' });
      const client = new NodeClient(options);

      const event: Event = { server_name: 'foo' };
      const hint: EventHint = {};
      client['_prepareEvent'](event, hint, currentScope, isolationScope);

      expect(event.server_name).toEqual('foo');
      expect(event.server_name).not.toEqual('bar');
    });
  });

  describe('captureCheckIn', () => {
    it('sends a checkIn envelope', () => {
      const options = getDefaultNodeClientOptions({
        serverName: 'bar',
        release: '1.0.0',
        environment: 'dev',
      });
      const client = new NodeClient(options);

      const sendEnvelopeSpy = vi.spyOn(client, 'sendEnvelope');

      const id = client.captureCheckIn(
        { monitorSlug: 'foo', status: 'in_progress' },
        {
          schedule: {
            type: 'crontab',
            value: '0 * * * *',
          },
          checkinMargin: 2,
          maxRuntime: 12333,
          timezone: 'Canada/Eastern',
        },
      );

      expect(sendEnvelopeSpy).toHaveBeenCalledTimes(1);
      expect(sendEnvelopeSpy).toHaveBeenCalledWith([
        expect.any(Object),
        [
          [
            expect.any(Object),
            {
              check_in_id: id,
              monitor_slug: 'foo',
              status: 'in_progress',
              release: '1.0.0',
              environment: 'dev',
              monitor_config: {
                schedule: {
                  type: 'crontab',
                  value: '0 * * * *',
                },
                checkin_margin: 2,
                max_runtime: 12333,
                timezone: 'Canada/Eastern',
              },
            },
          ],
        ],
      ]);

      client.captureCheckIn({ monitorSlug: 'foo', status: 'ok', duration: 1222, checkInId: id });

      expect(sendEnvelopeSpy).toHaveBeenCalledTimes(2);
      expect(sendEnvelopeSpy).toHaveBeenCalledWith([
        expect.any(Object),
        [
          [
            expect.any(Object),
            {
              check_in_id: id,
              monitor_slug: 'foo',
              duration: 1222,
              status: 'ok',
              release: '1.0.0',
              environment: 'dev',
            },
          ],
        ],
      ]);
    });

    it('sends a checkIn envelope for heartbeat checkIns', () => {
      const options = getDefaultNodeClientOptions({
        serverName: 'server',
        release: '1.0.0',
        environment: 'dev',
      });
      const client = new NodeClient(options);

      const sendEnvelopeSpy = vi.spyOn(client, 'sendEnvelope');

      const id = client.captureCheckIn({ monitorSlug: 'heartbeat-monitor', status: 'ok' });

      expect(sendEnvelopeSpy).toHaveBeenCalledTimes(1);
      expect(sendEnvelopeSpy).toHaveBeenCalledWith([
        expect.any(Object),
        [
          [
            expect.any(Object),
            {
              check_in_id: id,
              monitor_slug: 'heartbeat-monitor',
              status: 'ok',
              release: '1.0.0',
              environment: 'dev',
            },
          ],
        ],
      ]);
    });

    it('does not send a checkIn envelope if disabled', () => {
      const options = getDefaultNodeClientOptions({ serverName: 'bar', enabled: false });
      const client = new NodeClient(options);

      const sendEnvelopeSpy = vi.spyOn(client, 'sendEnvelope');

      client.captureCheckIn({ monitorSlug: 'foo', status: 'in_progress' });

      expect(sendEnvelopeSpy).toHaveBeenCalledTimes(0);
    });
  });

  describe('log capture', () => {
    it('adds server name to log attributes', () => {
      const options = getDefaultNodeClientOptions();
      const client = new NodeClient(options);

      const log: Log = { level: 'info', message: 'test message', attributes: {} };
      client.emit('beforeCaptureLog', log);

      expect(log.attributes).toEqual({
        'server.address': expect.any(String),
      });
    });

    it('preserves existing log attributes', () => {
      const serverName = 'test-server';
      const options = getDefaultNodeClientOptions({ serverName });
      const client = new NodeClient(options);

      const log: Log = { level: 'info', message: 'test message', attributes: { 'existing.attr': 'value' } };
      client.emit('beforeCaptureLog', log);

      expect(log.attributes).toEqual({
        'existing.attr': 'value',
        'server.address': serverName,
      });
    });
  });

  describe('close', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('shuts down the OTel trace provider', async () => {
      const shutdownSpy = vi.fn().mockResolvedValue(true);
      const forceFlushSpy = vi.fn().mockResolvedValue(undefined);

      const client = new NodeClient(getDefaultNodeClientOptions());

      client.traceProvider = {
        shutdown: shutdownSpy,
        forceFlush: forceFlushSpy,
      } as unknown as SentryTracerProvider;

      const result = await client.close();

      // ensure we return the flush result rather than void from the traceProvider shutdown
      expect(result).toBe(true);

      expect(shutdownSpy).toHaveBeenCalledTimes(1);

      // close calls flush and flush force-flushes the traceProvider
      expect(forceFlushSpy).toHaveBeenCalledTimes(1);
    });

    it('stops client report tracking when closed', async () => {
      const originalListeners = process.listeners('beforeExit');
      const client = new NodeClient(getDefaultNodeClientOptions({ sendClientReports: true }));
      const listenersBeforeTracking = process.listeners('beforeExit');
      const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
      const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

      client.startClientReportTracking();

      const addedListeners = process
        .listeners('beforeExit')
        .filter(listener => !listenersBeforeTracking.includes(listener));
      const [intervalResult] = setIntervalSpy.mock.results;

      await client.close();

      expect(addedListeners).toHaveLength(1);
      expect(process.listeners('beforeExit')).toEqual(originalListeners);
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
      expect(clearIntervalSpy).toHaveBeenCalledWith(intervalResult?.value);
    });

    it('removes the exit flush listener when closed', async () => {
      const originalListeners = process.listeners('beforeExit');
      const client = new NodeClient(getDefaultNodeClientOptions({ sendClientReports: false }));

      const addedListeners = process.listeners('beforeExit').filter(listener => !originalListeners.includes(listener));

      await client.close();

      expect(addedListeners).toHaveLength(1);
      expect(process.listeners('beforeExit')).toEqual(originalListeners);
    });
  });

  describe('flush', () => {
    it('sends buffered streamed spans before the process exits', async () => {
      const send = vi.fn(() => resolvedSyncPromise({}));
      mockSdkInit({
        tracesSampleRate: 1,
        traceLifecycle: 'stream',
        transport: () => createTransport({ recordDroppedEvent: () => undefined }, send),
      });

      startSpan({ name: 'cron-job' }, () => {});
      await new Promise(resolve => setImmediate(resolve));
      expect(send).not.toHaveBeenCalled();

      process.emit('beforeExit', 0);

      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('"type":"span"') }));

      await getClient()?.close();
    });

    it('flush returns immediately when nothing is processing', async () => {
      const options = getDefaultNodeClientOptions();
      const client = new NodeClient(options);

      const startTime = Date.now();
      const result = await client.flush(1000);
      const elapsed = Date.now() - startTime;

      expect(result).toBe(true);
      expect(elapsed).toBeLessThan(100);
    });

    it('flush does not block process exit with unref timers', async () => {
      const options = getDefaultNodeClientOptions();
      const client = new NodeClient(options);

      const result = await client.flush(5000);
      expect(result).toBe(true);
    });
  });
});
