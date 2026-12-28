import type { Nuxt } from '@nuxt/schema';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupCloudflareEntry } from '../../src/vite/cloudflare';

vi.mock('@nuxt/kit', () => ({
  createResolver: () => ({ resolve: (input: string) => input }),
}));

type HookCallback = (arg: unknown) => void;

describe('setupCloudflareEntry', () => {
  const app = { baseURL: '/', buildAssetsDir: '/_nuxt/' };
  let consoleWarnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    consoleWarnSpy.mockRestore();
  });

  it('wraps the entry and adds its Nitro plugin before the plugins of the app on a Cloudflare preset', () => {
    const callbacks: HookCallback[] = [];
    const nuxt = { options: { app }, hook: (_name: string, callback: HookCallback) => callbacks.push(callback) };
    const nitro = {
      options: {
        preset: 'cloudflare-module',
        entry: '/app/entry.mjs',
        plugins: ['/app/server/plugins/sentry.ts'],
        virtual: {},
        database: {},
      },
      hooks: { hook: vi.fn() },
    };

    setupCloudflareEntry(nuxt as unknown as Nuxt, '/app/sentry.cloudflare.config.ts');
    callbacks.forEach(callback => callback(nitro));

    expect(nitro.options).toEqual({
      preset: 'cloudflare-module',
      entry: '/app/entry.mjs',
      plugins: ['./runtime/plugins/cloudflare-entry.server', '/app/server/plugins/sentry.ts'],
      rollupConfig: { output: {}, plugins: [expect.objectContaining({ name: 'sentry-nitro-cloudflare-entry' })] },
      virtual: {},
      database: {},
    });
    expect(consoleWarnSpy).not.toHaveBeenCalled();
  });

  it('adds its Nitro plugin before the plugins of the app in the prerenderer', () => {
    const callbacks: HookCallback[] = [];
    const nuxt = { options: { app }, hook: (_name: string, callback: HookCallback) => callbacks.push(callback) };
    const nitroHooks: Record<string, HookCallback> = {};
    const nitro = {
      options: {
        preset: 'cloudflare-module',
        entry: '/app/entry.mjs',
        plugins: [] as string[],
        virtual: {},
        database: {},
      },
      hooks: { hook: (name: string, callback: HookCallback) => (nitroHooks[name] = callback) },
    };
    const prerenderConfig = { plugins: ['/app/server/plugins/sentry.ts'] };

    setupCloudflareEntry(nuxt as unknown as Nuxt, '/app/sentry.cloudflare.config.ts');
    callbacks.forEach(callback => callback(nitro));
    nitroHooks['prerender:config']?.(prerenderConfig);

    expect(prerenderConfig.plugins).toEqual([
      './runtime/plugins/cloudflare-entry.server',
      '/app/server/plugins/sentry.ts',
    ]);
  });

  it('leaves the `cloudflare-d1` databases out of the database instrumentation', () => {
    const callbacks: HookCallback[] = [];
    const nuxt = { options: { app }, hook: (_name: string, callback: HookCallback) => callbacks.push(callback) };
    const nitro = {
      options: {
        preset: 'cloudflare-module',
        entry: '/app/entry.mjs',
        plugins: [] as string[],
        virtual: { '#sentry/database-config.mjs': () => 'export const databaseConfig = {};' },
        database: {
          default: { connector: 'cloudflare-d1', options: { bindingName: 'DB' } },
          hyperdrive: { connector: 'postgresql', options: { url: 'postgresql://localhost' } },
        },
      },
      hooks: { hook: vi.fn() },
    };

    setupCloudflareEntry(nuxt as unknown as Nuxt, '/app/sentry.cloudflare.config.ts');
    callbacks.forEach(callback => callback(nitro));

    expect(nitro.options.virtual['#sentry/database-config.mjs']()).toBe(
      'export const databaseConfig = {"hyperdrive":{"connector":"postgresql","options":{"url":"postgresql://localhost"}}};',
    );
  });

  it('does nothing on a non-Cloudflare preset', () => {
    const callbacks: HookCallback[] = [];
    const nuxt = { options: { app }, hook: (_name: string, callback: HookCallback) => callbacks.push(callback) };
    const nitro = { options: { preset: 'node-server', entry: '/app/entry.mjs', plugins: [] as string[] } };

    setupCloudflareEntry(nuxt as unknown as Nuxt, '/app/sentry.cloudflare.config.ts');
    callbacks.forEach(callback => callback(nitro));

    expect(nitro.options).toEqual({ preset: 'node-server', entry: '/app/entry.mjs', plugins: [] });
  });

  it('does nothing in dev, where the `cloudflare-dev` preset runs the dev entry of Nitro', () => {
    const callbacks: HookCallback[] = [];
    const nuxt = { options: { app }, hook: (_name: string, callback: HookCallback) => callbacks.push(callback) };
    const nitro = {
      options: { preset: 'cloudflare-dev', dev: true, entry: '/app/nitro-dev.mjs', plugins: [] as string[] },
    };

    setupCloudflareEntry(nuxt as unknown as Nuxt, '/app/sentry.cloudflare.config.ts');
    callbacks.forEach(callback => callback(nitro));

    expect(nitro.options).toEqual({ preset: 'cloudflare-dev', dev: true, entry: '/app/nitro-dev.mjs', plugins: [] });
    expect(consoleWarnSpy).not.toHaveBeenCalled();
  });

  it('warns and leaves a `sentryCloudflareNitroPlugin` of the app on with the `cloudflare-worker` preset', () => {
    const callbacks: HookCallback[] = [];
    const nuxt = { options: { app }, hook: (_name: string, callback: HookCallback) => callbacks.push(callback) };
    const nitro = {
      options: { preset: 'cloudflare-worker', entry: '/app/entry.mjs', plugins: ['/app/server/plugins/sentry.ts'] },
    };

    setupCloudflareEntry(nuxt as unknown as Nuxt, '/app/sentry.cloudflare.config.ts');
    callbacks.forEach(callback => callback(nitro));

    expect(nitro.options).toEqual({
      preset: 'cloudflare-worker',
      entry: '/app/entry.mjs',
      plugins: ['/app/server/plugins/sentry.ts'],
    });
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      '[Sentry] The Worker of the `cloudflare-worker` preset has no default export, so Sentry cannot wrap it with `withSentry`. Use the `cloudflare-module` preset to set up the SDK from `sentry.cloudflare.config.ts`.',
    );
  });

  it('does nothing when Nuxt prepares the types', () => {
    const callbacks: HookCallback[] = [];
    const nuxt = {
      options: { _prepare: true },
      hook: (_name: string, callback: HookCallback) => callbacks.push(callback),
    };
    const nitro = { options: { preset: 'cloudflare-module', entry: '/app/entry.mjs', plugins: [] as string[] } };

    setupCloudflareEntry(nuxt as unknown as Nuxt, '/app/sentry.cloudflare.config.ts');
    callbacks.forEach(callback => callback(nitro));

    expect(nitro.options).toEqual({ preset: 'cloudflare-module', entry: '/app/entry.mjs', plugins: [] });
  });
});
