import * as fs from 'node:fs';
import type { Client, Event } from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs', async importOriginal => {
  const original = await importOriginal<typeof fs>();
  return {
    ...original,
    existsSync: vi.fn(original.existsSync),
    readFile: vi.fn(original.readFile),
    readFileSync: vi.fn(original.readFileSync),
  };
});

type GlobalWithModules = typeof globalThis & { __SENTRY_SERVER_MODULES__?: Record<string, string> | string };

describe('modulesIntegration', () => {
  afterEach(() => {
    delete (globalThis as GlobalWithModules).__SENTRY_SERVER_MODULES__;
    vi.resetModules();
    vi.clearAllMocks();
  });

  // Without a bundler, the placeholder resolves to the global.
  it('uses the modules that replace `__SENTRY_SERVER_MODULES__` as is', async () => {
    (globalThis as GlobalWithModules).__SENTRY_SERVER_MODULES__ = { '@sentry/build-injected': '1.2.3' };
    const { modulesIntegration } = await import('../../src/integrations/modules');

    expect(modulesIntegration().getModules?.()).toEqual({ '@sentry/build-injected': '1.2.3' });
  });

  it('parses modules that replace `__SENTRY_SERVER_MODULES__` as JSON', async () => {
    (globalThis as GlobalWithModules).__SENTRY_SERVER_MODULES__ = JSON.stringify({ '@sentry/build-injected': '1.2.3' });
    const { modulesIntegration } = await import('../../src/integrations/modules');

    expect(modulesIntegration().getModules?.()).toEqual({ '@sentry/build-injected': '1.2.3' });
  });

  it('reads the modules asynchronously and only once for concurrent events', async () => {
    const { modulesIntegration } = await import('../../src/integrations/modules');
    const integration = modulesIntegration();
    const processEvent = (event: Event) => integration.processEvent?.(event, {}, {} as Client);
    vi.clearAllMocks();

    const first = processEvent({ modules: { custom: '1.0.0' } });
    const second = processEvent({});
    expect(first).toBeInstanceOf(Promise);

    const modules = (await second)?.modules;
    expect(modules).toMatchObject({ '@sentry/core': expect.any(String) });
    expect((await first)?.modules).toEqual({ custom: '1.0.0', ...modules });

    const paths = vi.mocked(fs.readFile).mock.calls.map(([path]) => path);
    expect(paths.filter(path => String(path).endsWith('node_modules/@sentry/core/package.json'))).toHaveLength(1);

    // Cached, so later events are processed synchronously
    expect(processEvent({})).toEqual({ modules });
    expect(fs.readFile).toHaveBeenCalledTimes(paths.length);
    expect(fs.existsSync).not.toHaveBeenCalled();
    expect(fs.readFileSync).not.toHaveBeenCalled();
  });

  it('adds injected modules synchronously and without file reads', async () => {
    (globalThis as GlobalWithModules).__SENTRY_SERVER_MODULES__ = { '@sentry/build-injected': '1.2.3' };
    const { modulesIntegration } = await import('../../src/integrations/modules');
    vi.clearAllMocks();

    expect(modulesIntegration().processEvent?.({}, {}, {} as Client)).toEqual({
      modules: { '@sentry/build-injected': '1.2.3' },
    });
    expect(fs.readFile).not.toHaveBeenCalled();
  });
});
