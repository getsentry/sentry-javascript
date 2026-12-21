import type { Client } from '@sentry/core';
import type { isNuxtError as nuxtIsNuxtError, NuxtApp } from 'nuxt/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentPublicInstance } from 'vue';
import errorBoundaryPlugin from '../../../src/runtime/plugins/error-boundary.server';

const captureException = vi.hoisted(() => vi.fn());
const getClient = vi.hoisted(() => vi.fn<() => Client | undefined>());

vi.mock(import('@sentry/core'), async importOriginal => {
  const mod = await importOriginal();
  return {
    ...mod,
    captureException: captureException as typeof mod.captureException,
    getClient: getClient as typeof mod.getClient,
  };
});

vi.mock(import('nuxt/app'), () => ({
  defineNuxtPlugin: vi.fn(plugin => plugin),
  isNuxtError: vi.fn(() => false) as unknown as typeof nuxtIsNuxtError,
}));

type Hook = (...args: unknown[]) => void;

function renderWithBoundaryError(error: Error, instance: ComponentPublicInstance): void {
  const hooks = new Map<string, Hook>();
  const nuxtApp = {
    payload: {},
    hook: (name: string, hook: Hook) => hooks.set(name, hook),
  } as unknown as NuxtApp;
  (errorBoundaryPlugin as unknown as (nuxtApp: NuxtApp) => void)(nuxtApp);

  hooks.get('vue:error')?.(error, instance, 'setup function');
  hooks.get('app:rendered')?.({ ssrContext: {} });
}

describe('SSR error boundary plugin', () => {
  const instance = { $props: { productId: '42' } } as unknown as ComponentPublicInstance;

  beforeEach(() => {
    getClient.mockReturnValue({ getOptions: () => ({}) } as unknown as Client);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('reports an error caught by an SSR error boundary after the render', () => {
    const error = new TypeError("Cannot read properties of undefined (reading 'price')");

    renderWithBoundaryError(error, instance);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(error, {
      captureContext: { contexts: { nuxt: { info: 'setup function' } } },
      mechanism: { handled: false, type: 'auto.function.nuxt.vue-error' },
    });
  });

  // A custom Nitro `error` hook never sees these errors, so the switch must not drop them.
  it('reports when `enableNitroErrorHandler` is false', () => {
    getClient.mockReturnValue({ getOptions: () => ({ enableNitroErrorHandler: false }) } as unknown as Client);
    const error = new TypeError("Cannot read properties of undefined (reading 'price')");

    renderWithBoundaryError(error, instance);

    expect(captureException).toHaveBeenCalledWith(error, expect.anything());
  });
});
