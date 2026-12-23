import type { Integration } from '@sentry/core';
import {
  debug,
  getCurrentScope,
  originalConsoleMethods,
  SDK_VERSION,
  spanToJSON,
  startInactiveSpan,
} from '@sentry/core';
import * as SentryOpentelemetry from '@sentry/opentelemetry';
import * as SentryServerUtils from '@sentry/server-utils';
import { afterEach, beforeEach, describe, expect, it, type Mock, type MockInstance, onTestFinished, vi } from 'vitest';
import { close, getClient, NodeClient, serveTunnelIntegration } from '../../src/';
import { init } from '../../src/sdk';
import type { NodeOptions } from '../../src/types';
import { cleanupOtel } from '../helpers/mockSdkInit';

// eslint-disable-next-line no-var
declare var global: any;

const PUBLIC_DSN = 'https://username@domain/123';

const OTEL_API_GLOBAL_KEY = Symbol.for('opentelemetry.js.api.1');

class MockIntegration implements Integration {
  public name: string;
  public setupOnce: Mock = vi.fn();
  public constructor(name: string) {
    this.name = name;
  }
}

describe('init()', () => {
  let mockGetTracingIntegrations: MockInstance = vi.fn(() => []);

  beforeEach(() => {
    global.__SENTRY__ = {};

    // prevent the debug from being enabled, resulting in console.log calls
    vi.spyOn(debug, 'enable').mockImplementation(() => {});

    mockGetTracingIntegrations = vi.spyOn(SentryServerUtils, 'getTracingIntegrations').mockImplementation(() => []);
  });

  afterEach(() => {
    cleanupOtel();

    vi.clearAllMocks();
  });

  describe('tunnel', () => {
    it('serves the managed tunnel with `serveTunnelIntegration` and sends its own envelopes directly', () => {
      init({ dsn: PUBLIC_DSN, integrations: [serveTunnelIntegration()] });

      const options = getClient<NodeClient>()?.getOptions();
      expect(options?.tunnel).toBeUndefined();
      expect(options?._managedTunnel).toEqual({});
    });

    it('keeps a `tunnel` string as the URL for its own envelopes', () => {
      init({ dsn: PUBLIC_DSN, tunnel: 'https://example.com/tunnel' });

      const options = getClient<NodeClient>()?.getOptions();
      expect(options?.tunnel).toBe('https://example.com/tunnel');
      expect(options?._managedTunnel).toBeUndefined();
    });
  });

  describe('metadata', () => {
    it('has the correct metadata', () => {
      init({ dsn: PUBLIC_DSN });

      const client = getClient<NodeClient>();

      expect(client?.getSdkMetadata()).toEqual(
        expect.objectContaining({
          sdk: {
            name: 'sentry.javascript.node',
            version: SDK_VERSION,
            packages: [{ name: 'npm:@sentry/node', version: SDK_VERSION }],
          },
        }),
      );
    });
  });

  describe('integrations', () => {
    it('only installs the required spanStreaming integration if default integrations are disabled', () => {
      init({ dsn: PUBLIC_DSN, defaultIntegrations: false });

      const client = getClient();

      expect(client?.getOptions().integrations.map(integration => integration.name)).toEqual(['SpanStreaming']);

      expect(mockGetTracingIntegrations).toHaveBeenCalledTimes(0);
    });

    it('installs merged default integrations, with overrides provided through options', () => {
      const mockDefaultIntegrations = [
        new MockIntegration('Some mock integration 2.1'),
        new MockIntegration('Some mock integration 2.2'),
      ];

      const mockIntegrations = [
        new MockIntegration('Some mock integration 2.1'),
        new MockIntegration('Some mock integration 2.3'),
      ];

      init({ dsn: PUBLIC_DSN, integrations: mockIntegrations, defaultIntegrations: mockDefaultIntegrations });

      expect(mockDefaultIntegrations[0]?.setupOnce as Mock).toHaveBeenCalledTimes(0);
      expect(mockDefaultIntegrations[1]?.setupOnce as Mock).toHaveBeenCalledTimes(1);
      expect(mockIntegrations[0]?.setupOnce as Mock).toHaveBeenCalledTimes(1);
      expect(mockIntegrations[1]?.setupOnce as Mock).toHaveBeenCalledTimes(1);
      expect(mockGetTracingIntegrations).toHaveBeenCalledTimes(0);
    });

    it('installs integrations returned from a callback function', () => {
      const mockDefaultIntegrations = [
        new MockIntegration('Some mock integration 3.1'),
        new MockIntegration('Some mock integration 3.2'),
      ];

      const newIntegration = new MockIntegration('Some mock integration 3.3');

      init({
        dsn: PUBLIC_DSN,
        defaultIntegrations: mockDefaultIntegrations,
        integrations: integrations => {
          const newIntegrations = [...integrations];
          newIntegrations[1] = newIntegration;
          return newIntegrations;
        },
      });

      expect(mockDefaultIntegrations[0]?.setupOnce as Mock).toHaveBeenCalledTimes(1);
      expect(mockDefaultIntegrations[1]?.setupOnce as Mock).toHaveBeenCalledTimes(0);
      expect(newIntegration.setupOnce).toHaveBeenCalledTimes(1);
      expect(mockGetTracingIntegrations).toHaveBeenCalledTimes(0);
    });

    it('installs performance default instrumentations if tracing is enabled', () => {
      const autoPerformanceIntegration = new MockIntegration('Some mock integration 4.4');

      mockGetTracingIntegrations.mockReset().mockImplementation(() => [autoPerformanceIntegration]);

      const mockIntegrations = [
        new MockIntegration('Some mock integration 4.1'),
        new MockIntegration('Some mock integration 4.3'),
      ];

      init({
        dsn: PUBLIC_DSN,
        integrations: mockIntegrations,
        tracesSampleRate: 1,
      });

      expect(mockIntegrations[0]?.setupOnce as Mock).toHaveBeenCalledTimes(1);
      expect(mockIntegrations[1]?.setupOnce as Mock).toHaveBeenCalledTimes(1);
      expect(autoPerformanceIntegration.setupOnce).toHaveBeenCalledTimes(1);
      expect(mockGetTracingIntegrations).toHaveBeenCalledTimes(1);

      const client = getClient();
      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          integrations: expect.arrayContaining([mockIntegrations[0], mockIntegrations[1], autoPerformanceIntegration]),
        }),
      );
    });

    it('installs performance default instrumentations if tracing is enabled via `SENTRY_TRACES_SAMPLE_RATE`', () => {
      const autoPerformanceIntegration = new MockIntegration('Some mock integration 4.5');
      mockGetTracingIntegrations.mockReset().mockImplementation(() => [autoPerformanceIntegration]);

      process.env.SENTRY_TRACES_SAMPLE_RATE = '1';

      try {
        init({ dsn: PUBLIC_DSN });
      } finally {
        delete process.env.SENTRY_TRACES_SAMPLE_RATE;
      }

      expect(autoPerformanceIntegration.setupOnce).toHaveBeenCalledTimes(1);
      expect(mockGetTracingIntegrations).toHaveBeenCalledTimes(1);

      const client = getClient();
      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          integrations: expect.arrayContaining([autoPerformanceIntegration]),
        }),
      );
    });

    it('installs spanStreaming integration by default', () => {
      init({ dsn: PUBLIC_DSN });
      const client = getClient();

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          integrations: expect.arrayContaining([expect.objectContaining({ name: 'SpanStreaming' })]),
        }),
      );
    });

    it("doesn't install spanStreaming integration when traceLifecycle is 'static'", () => {
      init({ dsn: PUBLIC_DSN, traceLifecycle: 'static' });

      const client = getClient();
      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          integrations: expect.not.arrayContaining([expect.objectContaining({ name: 'SpanStreaming' })]),
        }),
      );
    });

    it('installs spanStreaming integration even with custom defaultIntegrations', () => {
      init({ dsn: PUBLIC_DSN, defaultIntegrations: [] });
      const client = getClient();

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          integrations: expect.arrayContaining([expect.objectContaining({ name: 'SpanStreaming' })]),
        }),
      );
    });
  });

  describe('OpenTelemetry', () => {
    it('does not set up a tracer provider by default', () => {
      init({ dsn: PUBLIC_DSN });

      const client = getClient<NodeClient>();

      expect(client?.traceProvider).not.toBeDefined();
    });

    it('uses the AsyncLocalStorage context strategy by default', () => {
      const alsStrategySpy = vi.spyOn(SentryServerUtils, 'setAsyncLocalStorageAsyncContextStrategy');
      const otelStrategySpy = vi.spyOn(SentryOpentelemetry, 'setOpenTelemetryContextAsyncContextStrategy');

      init({ dsn: PUBLIC_DSN });

      expect(alsStrategySpy).toHaveBeenCalledTimes(1);
      expect(otelStrategySpy).not.toHaveBeenCalled();
    });

    it('allows to opt-in to OpenTelemetry setup', () => {
      init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: true });

      const client = getClient<NodeClient>();

      expect(client?.traceProvider).toBeInstanceOf(SentryOpentelemetry.SentryTracerProvider);
    });

    it('uses the OpenTelemetry context strategy when opting in', () => {
      const alsStrategySpy = vi.spyOn(SentryServerUtils, 'setAsyncLocalStorageAsyncContextStrategy');
      const otelStrategySpy = vi.spyOn(SentryOpentelemetry, 'setOpenTelemetryContextAsyncContextStrategy');

      init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: true });

      expect(otelStrategySpy).toHaveBeenCalledTimes(1);
      expect(alsStrategySpy).not.toHaveBeenCalled();
    });

    it('carries non-Sentry slots of a version-mismatched OTel API registry over into the recreated one', () => {
      // Must be a complete DiagLogger: once carried over, the SDK's api copy resolves it and
      // calls it for its own diag output.
      const diagLogger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), verbose: vi.fn() };
      const meterProvider = { getMeter: vi.fn() };
      const propagator = { inject: vi.fn() };
      global[OTEL_API_GLOBAL_KEY] = {
        version: '0.0.1',
        diag: diagLogger,
        metrics: meterProvider,
        propagation: propagator,
      };

      init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: true });

      const registry = global[OTEL_API_GLOBAL_KEY];

      expect(registry?.trace).toBeDefined();
      expect(registry?.diag).toBe(diagLogger);
      expect(registry?.metrics).toBe(meterProvider);
      // propagation is claimed by Sentry's own propagator, not carried over
      expect(registry?.propagation).not.toBe(propagator);
    });

    it('does not recreate the OTel API registry when another tracer provider is already registered', () => {
      const existingProvider = { getTracer: vi.fn() };
      const existingRegistry = { version: '0.0.1', trace: existingProvider };
      global[OTEL_API_GLOBAL_KEY] = existingRegistry;

      init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: true });

      const client = getClient<NodeClient>();

      expect(client?.traceProvider).not.toBeDefined();
      expect(global[OTEL_API_GLOBAL_KEY]).toBe(existingRegistry);
      expect(existingRegistry.trace).toBe(existingProvider);

      global[OTEL_API_GLOBAL_KEY] = undefined;
    });
  });

  describe('backpressure handling', () => {
    async function getSampleRateAfterRateLimit(options: NodeOptions): Promise<unknown> {
      vi.useFakeTimers();
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const client = init({
        dsn: PUBLIC_DSN,
        tracesSampleRate: 1,
        transport: () => ({
          send: () =>
            Promise.resolve({
              statusCode: 429,
              headers: { 'x-sentry-rate-limits': '60:transaction:organization', 'retry-after': null },
            }),
          flush: () => Promise.resolve(true),
        }),
        ...options,
      });

      await client?.sendEnvelope([{}, []]);
      await vi.advanceTimersByTimeAsync(10_000);
      getCurrentScope().setPropagationContext({ traceId: '12312012123120121231201212312012', sampleRand: 0 });

      return spanToJSON(startInactiveSpan({ name: 'GET /api/users' })).attributes['sentry.sample_rate'];
    }

    it('lowers the sample rate while rate limited by default', async () => {
      expect(await getSampleRateAfterRateLimit({})).toBe(0.5);
    });

    it('keeps the sample rate with `enableBackpressureHandling: false`', async () => {
      expect(await getSampleRateAfterRateLimit({ enableBackpressureHandling: false })).toBe(1);
    });
  });

  it('returns initialized client', () => {
    const client = init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: false });

    expect(client).toBeInstanceOf(NodeClient);
  });

  describe('when called again', () => {
    // `consoleSandbox` calls the method stored in `originalConsoleMethods`, so a
    // spy on `console.warn` misses the warning once the console is instrumented.
    const originalWarn = originalConsoleMethods.warn;
    let warnSpy: Mock;

    beforeEach(() => {
      warnSpy = vi.fn();
      originalConsoleMethods.warn = warnSpy;
    });

    afterEach(() => {
      if (originalWarn) {
        originalConsoleMethods.warn = originalWarn;
      } else {
        delete originalConsoleMethods.warn;
      }
    });

    it('warns and replaces the active client', () => {
      const first = init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: false });
      const second = init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: false });

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('`Sentry.init()` was called more than once'));
      expect(second).not.toBe(first);
      expect(getClient()).toBe(second);
    });

    it('does not warn after close()', async () => {
      init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: false });
      await close();
      const second = init({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: false });

      expect(warnSpy).not.toHaveBeenCalled();
      expect(getClient()).toBe(second);
    });
  });

  describe('Vercel keep-alive', () => {
    let vercelInit: typeof init;
    let VercelNodeClient: typeof NodeClient;

    beforeEach(async () => {
      // The keep-alive listeners are registered once per module instance, so each test needs a fresh one.
      vi.resetModules();
      ({ init: vercelInit } = await import('../../src/sdk'));
      ({ NodeClient: VercelNodeClient } = await import('../../src/sdk/client'));
    });

    it('registers a SIGTERM handler on Vercel', () => {
      const originalVercelEnv = process.env.VERCEL;
      process.env.VERCEL = '1';

      const baselineListeners = process.listeners('SIGTERM');

      vercelInit({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: false });

      const postInitListeners = process.listeners('SIGTERM');
      const addedListeners = postInitListeners.filter(l => !baselineListeners.includes(l));

      expect(addedListeners).toHaveLength(1);

      // Cleanup: remove the handler we added in this test.
      process.off('SIGTERM', addedListeners[0] as any);
      process.env.VERCEL = originalVercelEnv;
    });

    it('flushes when SIGTERM is received on Vercel', () => {
      const originalVercelEnv = process.env.VERCEL;
      process.env.VERCEL = '1';

      const baselineListeners = process.listeners('SIGTERM');

      const client = vercelInit({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: false });
      expect(client).toBeInstanceOf(VercelNodeClient);

      const flushSpy = vi.spyOn(client as InstanceType<typeof VercelNodeClient>, 'flush').mockResolvedValue(true);

      const postInitListeners = process.listeners('SIGTERM');
      const addedListeners = postInitListeners.filter(l => !baselineListeners.includes(l));
      expect(addedListeners).toHaveLength(1);

      process.emit('SIGTERM');

      expect(flushSpy).toHaveBeenCalledWith(200);

      // Cleanup: remove the handler we added in this test.
      process.off('SIGTERM', addedListeners[0] as any);
      process.env.VERCEL = originalVercelEnv;
    });

    it('does not register a SIGTERM handler when not running on Vercel', () => {
      const originalVercelEnv = process.env.VERCEL;
      delete process.env.VERCEL;

      const baselineListeners = process.listeners('SIGTERM');

      vercelInit({ dsn: PUBLIC_DSN, enableOpenTelemetrySetup: false });

      const postInitListeners = process.listeners('SIGTERM');
      const addedListeners = postInitListeners.filter(l => !baselineListeners.includes(l));

      expect(addedListeners).toHaveLength(0);

      process.env.VERCEL = originalVercelEnv;
    });
  });

  describe('environment variable options', () => {
    const originalProcessEnv = { ...process.env };

    afterEach(() => {
      process.env = originalProcessEnv;
      global.__SENTRY__ = {};
      cleanupOtel();
      vi.clearAllMocks();
    });

    it('sets debug from `SENTRY_DEBUG` env variable', () => {
      process.env.SENTRY_DEBUG = '1';

      const client = init({ dsn: PUBLIC_DSN });

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          debug: true,
        }),
      );
    });

    it('prefers `debug` option over `SENTRY_DEBUG` env variable', () => {
      process.env.SENTRY_DEBUG = '1';

      const client = init({ dsn: PUBLIC_DSN, debug: false });

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          debug: false,
        }),
      );
    });

    it('sets tracesSampleRate from `SENTRY_TRACES_SAMPLE_RATE` env variable', () => {
      process.env.SENTRY_TRACES_SAMPLE_RATE = '0.5';

      const client = init({ dsn: PUBLIC_DSN });

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          tracesSampleRate: 0.5,
        }),
      );
    });

    it('prefers `tracesSampleRate` option over `SENTRY_TRACES_SAMPLE_RATE` env variable', () => {
      process.env.SENTRY_TRACES_SAMPLE_RATE = '0.5';

      const client = init({ dsn: PUBLIC_DSN, tracesSampleRate: 0.1 });

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          tracesSampleRate: 0.1,
        }),
      );
    });

    it('sets release from `SENTRY_RELEASE` env variable', () => {
      process.env.SENTRY_RELEASE = '1.0.0';

      const client = init({ dsn: PUBLIC_DSN });

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          release: '1.0.0',
        }),
      );
    });

    it('prefers `release` option over `SENTRY_RELEASE` env variable', () => {
      process.env.SENTRY_RELEASE = '1.0.0';

      const client = init({ dsn: PUBLIC_DSN, release: '2.0.0' });

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          release: '2.0.0',
        }),
      );
    });

    it('sets environment from `SENTRY_ENVIRONMENT` env variable', () => {
      process.env.SENTRY_ENVIRONMENT = 'production';

      const client = init({ dsn: PUBLIC_DSN });

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          environment: 'production',
        }),
      );
    });

    it('prefers `environment` option over `SENTRY_ENVIRONMENT` env variable', () => {
      process.env.SENTRY_ENVIRONMENT = 'production';

      const client = init({ dsn: PUBLIC_DSN, environment: 'staging' });

      expect(client?.getOptions()).toEqual(
        expect.objectContaining({
          environment: 'staging',
        }),
      );
    });

    describe('spotlight configuration', () => {
      afterEach(() => {
        delete process.env.SENTRY_SPOTLIGHT;
      });

      it('enables spotlight with default URL from `SENTRY_SPOTLIGHT` env variable (truthy value)', () => {
        process.env.SENTRY_SPOTLIGHT = 'true';

        const client = init({ dsn: PUBLIC_DSN });

        expect(client?.getOptions().spotlight).toBe(true);
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(true);
      });

      it('disables spotlight from `SENTRY_SPOTLIGHT` env variable (falsy value)', () => {
        process.env.SENTRY_SPOTLIGHT = 'false';

        const client = init({ dsn: PUBLIC_DSN });

        expect(client?.getOptions().spotlight).toBe(false);
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(false);
      });

      it('enables spotlight with custom URL from `SENTRY_SPOTLIGHT` env variable', () => {
        process.env.SENTRY_SPOTLIGHT = 'http://localhost:3000/stream';

        const client = init({ dsn: PUBLIC_DSN });

        expect(client?.getOptions().spotlight).toBe('http://localhost:3000/stream');
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(true);
      });

      it('enables spotlight with default URL from config `true`', () => {
        const client = init({ dsn: PUBLIC_DSN, spotlight: true });

        expect(client?.getOptions().spotlight).toBe(true);
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(true);
      });

      it('disables spotlight from config `false`', () => {
        const client = init({ dsn: PUBLIC_DSN, spotlight: false });

        expect(client?.getOptions().spotlight).toBe(false);
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(false);
      });

      it('enables spotlight with custom URL from config', () => {
        const client = init({ dsn: PUBLIC_DSN, spotlight: 'http://custom:8888/stream' });

        expect(client?.getOptions().spotlight).toBe('http://custom:8888/stream');
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(true);
      });

      it('config `false` overrides `SENTRY_SPOTLIGHT` env variable URL', () => {
        process.env.SENTRY_SPOTLIGHT = 'http://localhost:3000/stream';

        const client = init({ dsn: PUBLIC_DSN, spotlight: false });

        expect(client?.getOptions().spotlight).toBe(false);
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(false);
      });

      it('config `false` overrides `SENTRY_SPOTLIGHT` env variable truthy value', () => {
        process.env.SENTRY_SPOTLIGHT = 'true';

        const client = init({ dsn: PUBLIC_DSN, spotlight: false });

        expect(client?.getOptions().spotlight).toBe(false);
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(false);
      });

      it('config `false` with `SENTRY_SPOTLIGHT` env variable falsy value keeps spotlight disabled', () => {
        process.env.SENTRY_SPOTLIGHT = 'false';

        const client = init({ dsn: PUBLIC_DSN, spotlight: false });

        expect(client?.getOptions().spotlight).toBe(false);
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(false);
      });

      it('config URL overrides `SENTRY_SPOTLIGHT` env variable URL', () => {
        process.env.SENTRY_SPOTLIGHT = 'http://env:3000/stream';

        const client = init({ dsn: PUBLIC_DSN, spotlight: 'http://config:8888/stream' });

        expect(client?.getOptions().spotlight).toBe('http://config:8888/stream');
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(true);
      });

      it('config `true` with env var URL uses env var URL', () => {
        process.env.SENTRY_SPOTLIGHT = 'http://localhost:3000/stream';

        const client = init({ dsn: PUBLIC_DSN, spotlight: true });

        expect(client?.getOptions().spotlight).toBe('http://localhost:3000/stream');
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(true);
      });

      it('config `true` with env var truthy value uses default URL', () => {
        process.env.SENTRY_SPOTLIGHT = 'true';

        const client = init({ dsn: PUBLIC_DSN, spotlight: true });

        expect(client?.getOptions().spotlight).toBe(true);
        expect(client?.getOptions().integrations.some(integration => integration.name === 'Spotlight')).toBe(true);
      });
    });
  });
});
