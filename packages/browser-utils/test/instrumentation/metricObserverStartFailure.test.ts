import { afterEach, describe, expect, it, vi } from 'vitest';
// Loaded for its side effect, see `metricObserverOrdering.test.ts`.
import '@sentry/core';

// web-vitals can throw while it sets a metric up (#27390). The observers are started in a microtask,
// so a throw there is an unhandled rejection, which the SDK then reports to the user's own project.
describe('metric observer start failure', () => {
  const onUnhandledRejection = vi.fn();

  afterEach(() => {
    process.off('unhandledRejection', onUnhandledRejection);
    vi.resetModules();
    vi.doUnmock('web-vitals');
  });

  it('does not surface an error thrown by web-vitals', async () => {
    vi.doMock('web-vitals', () => ({
      onCLS: vi.fn(),
      onLCP: vi.fn(() => {
        throw new TypeError('WeakMap keys must be objects or non-registered symbols');
      }),
      onINP: vi.fn(),
      onTTFB: vi.fn(),
      onFCP: vi.fn(),
    }));
    process.on('unhandledRejection', onUnhandledRejection);
    const { addLcpInstrumentationHandler } = await import('../../src/instrumentation/performanceObserver');

    const cleanup = addLcpInstrumentationHandler(() => {}, true);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(onUnhandledRejection).not.toHaveBeenCalled();
    expect(cleanup).not.toThrow();
  });
});
