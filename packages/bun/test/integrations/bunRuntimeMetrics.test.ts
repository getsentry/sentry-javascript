import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from 'bun:test';
import { metrics } from '@sentry/core';

const mockElu = { idle: 700, active: 300, utilization: 0.3 };
const mockEluDelta = { idle: 700, active: 300, utilization: 0.3 };
const mockEventLoopUtilization = jest.fn((curr?: object, _prev?: object) => {
  if (curr) return mockEluDelta;
  return mockElu;
});

const realPerfHooks = await import('perf_hooks');
mock.module('perf_hooks', () => ({
  ...realPerfHooks,
  performance: { eventLoopUtilization: mockEventLoopUtilization },
}));

const { bunRuntimeMetricsIntegration } = await import('../../src/integrations/bunRuntimeMetrics');

describe('bunRuntimeMetricsIntegration', () => {
  let gaugeSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    jest.useFakeTimers();
    gaugeSpy = spyOn(metrics, 'gauge').mockImplementation(() => undefined);
    spyOn(metrics, 'count').mockImplementation(() => undefined);

    spyOn(process, 'cpuUsage').mockReturnValue({ user: 500_000, system: 200_000 });
    spyOn(process, 'memoryUsage').mockReturnValue({
      rss: 50_000_000,
      heapTotal: 30_000_000,
      heapUsed: 20_000_000,
      external: 1_000_000,
      arrayBuffers: 500_000,
    });

    mockEventLoopUtilization.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('setup', () => {
    it('does not throw if performance.eventLoopUtilization is unavailable', () => {
      mockEventLoopUtilization.mockImplementationOnce(() => {
        throw new Error('Not implemented');
      });

      const integration = bunRuntimeMetricsIntegration({ collectionIntervalMs: 1_000 });
      expect(() => integration.setup()).not.toThrow();
    });
  });

  const ORIGIN = { attributes: { 'sentry.origin': 'auto.bun.runtime_metrics' } };
  const BYTE = { unit: 'byte', attributes: { 'sentry.origin': 'auto.bun.runtime_metrics' } };

  describe('metric collection — defaults', () => {
    it('emits mem.rss, mem.heap_used, mem.heap_total (default on)', () => {
      const integration = bunRuntimeMetricsIntegration({ collectionIntervalMs: 1_000 });
      integration.setup();
      jest.advanceTimersByTime(1_000);

      expect(gaugeSpy).toHaveBeenCalledWith('bun.runtime.mem.rss', 50_000_000, BYTE);
      expect(gaugeSpy).toHaveBeenCalledWith('bun.runtime.mem.heap_used', 20_000_000, BYTE);
      expect(gaugeSpy).toHaveBeenCalledWith('bun.runtime.mem.heap_total', 30_000_000, BYTE);
    });

    it('emits mem.external / mem.array_buffers when opted in', () => {
      const integration = bunRuntimeMetricsIntegration({
        collectionIntervalMs: 1_000,
        collect: { memExternal: true },
      });
      integration.setup();
      jest.advanceTimersByTime(1_000);

      expect(gaugeSpy).toHaveBeenCalledWith('bun.runtime.mem.external', 1_000_000, BYTE);
      expect(gaugeSpy).toHaveBeenCalledWith('bun.runtime.mem.array_buffers', 500_000, BYTE);
    });

    it('emits event loop utilization metric', () => {
      const integration = bunRuntimeMetricsIntegration({ collectionIntervalMs: 1_000 });
      integration.setup();
      jest.advanceTimersByTime(1_000);

      expect(gaugeSpy).toHaveBeenCalledWith('bun.runtime.event_loop.utilization', 0.3, ORIGIN);
    });

    it('does not emit event loop utilization if performance.eventLoopUtilization threw during setup', () => {
      mockEventLoopUtilization.mockImplementationOnce(() => {
        throw new Error('Not implemented');
      });

      const integration = bunRuntimeMetricsIntegration({ collectionIntervalMs: 1_000 });
      integration.setup();
      jest.advanceTimersByTime(1_000);

      expect(gaugeSpy).not.toHaveBeenCalledWith(
        'bun.runtime.event_loop.utilization',
        expect.anything(),
        expect.anything(),
      );
    });
  });

  describe('opt-out', () => {
    it('skips mem.rss when memRss is false', () => {
      const integration = bunRuntimeMetricsIntegration({
        collectionIntervalMs: 1_000,
        collect: { memRss: false },
      });
      integration.setup();
      jest.advanceTimersByTime(1_000);

      expect(gaugeSpy).not.toHaveBeenCalledWith('bun.runtime.mem.rss', expect.anything(), expect.anything());
    });
  });

  describe('collectionIntervalMs minimum', () => {
    it('enforces minimum of 1000ms and warns', () => {
      const warnSpy = spyOn(globalThis.console, 'warn').mockImplementation(() => {});

      const integration = bunRuntimeMetricsIntegration({ collectionIntervalMs: 100 });
      integration.setup();

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('collectionIntervalMs'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('1000'));

      // Should fire at minimum 1000ms, not at 100ms
      jest.advanceTimersByTime(100);
      expect(gaugeSpy).not.toHaveBeenCalled();

      jest.advanceTimersByTime(900);
      expect(gaugeSpy).toHaveBeenCalled();
    });

    it('falls back to default when NaN', () => {
      const warnSpy = spyOn(globalThis.console, 'warn').mockImplementation(() => {});

      const integration = bunRuntimeMetricsIntegration({ collectionIntervalMs: NaN });
      integration.setup();

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('collectionIntervalMs'));

      // Should fire at the default 30000ms, not at 1000ms
      jest.advanceTimersByTime(1000);
      expect(gaugeSpy).not.toHaveBeenCalled();

      jest.advanceTimersByTime(29_000);
      expect(gaugeSpy).toHaveBeenCalled();
    });
  });
});
